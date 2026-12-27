import fs from 'node:fs'
import process from 'node:process'

import { $, cd, path, ProcessOutput } from 'zx'

// Suppress DEP0190 warning on Windows for zx shell usage
// This warning occurs because zx uses `shell: true` with child processes on Windows
// which triggers Node.js DEP0190: "Passing args to a child process with shell option true
// can lead to security vulnerabilities, as the arguments are not escaped, only concatenated."
// Since zx handles argument escaping internally, this warning is safe to suppress for our use case.
if (process.platform === 'win32') {
  process.removeAllListeners('warning')
  process.on('warning', (warning) => {
    if (
      warning.name === 'DeprecationWarning' &&
      warning.message.includes('DEP0190')
    ) {
      return // Ignore DEP0190 warnings
    }
    console.warn(warning)
  })
}

import {
  JOBS_SCRIPT,
  PRISMA_SCRIPT,
  SAMPLE_FUNCTION,
  SAMPLE_JOB_PERFORM_ARGS,
  SAMPLE_JOB_PERFORM_BODY,
  SAMPLE_CRON_JOB,
  SCHEDULE_CRON_JOB_SCRIPT,
} from './fixtures.mts'
import { projectDirectoryExists, projectFileExists } from './util.mts'

// job {
//   id: 1,
//   attempts: 0,
//   handler: `{
//     "name":"SampleJob",
//     "path":"SampleJob/SampleJob",
//     "args":[
//       "/Users/tobbe/tmp/cedar-test-project-e2e-cron/BACKGROUND_JOB_TEST.txt",
//       "0049550"
//     ]
//   }`,
//   queue: 'default',
//   priority: 50,
//   runAt: '2025-07-09T10:45:28.723Z',
//   cron: null,
//   lockedAt: null,
//   lockedBy: null,
//   lastError: null,
//   failedAt: null,
//   createdAt: '2025-07-09T10:45:28.726Z',
//   updatedAt: '2025-07-09T10:45:28.726Z'
// }
// This is not a complete type, but it's enough for the purpose of this test
type Job = {
  id: string
  handler: string
  runAt: string | null
  cron: string | null
}

$.env.DATABASE_URL = 'file:./dev.db'

async function main() {
  // Parse command line arguments
  const args = process.argv.slice(2)
  const cleanFlag = args.includes('--clean')
  const inputPath = args.find((arg) => !arg.startsWith('--'))

  if (!inputPath) {
    console.error('No project path provided')
    process.exit(1)
  }

  // Change to the project directory
  const projectPath = path.resolve(inputPath)
  cd(projectPath)

  console.log(`Running background jobs E2E tests in project: ${projectPath}`)

  // Run git clean if --clean flag is provided
  if (cleanFlag) {
    console.log('\n🧹 Running git clean...')
    try {
      await $`git clean -fdx -e node_modules && git reset --hard && yarn`
      console.log('Git clean completed')
    } catch (error) {
      if (error instanceof ProcessOutput) {
        console.error('Failed to run git clean')
        console.error(error.toString())
        process.exit(1)
      } else {
        throw error
      }
    }
  }

  const testFileName = 'BACKGROUND_JOB_TEST.txt'
  const testFileLocation = path.join(projectPath, testFileName)
  const testFileData = Math.floor(Math.random() * 1_000_000)
    .toString()
    .padStart(7, '0')

  // Run all test steps
  await runJobsSetup(projectPath)
  await migrateDatabase(projectPath)
  await confirmPrismaModelExists()
  await generateJob(projectPath, testFileLocation, testFileData)
  await generateCronJob(projectPath)
  await scheduleCronJob(projectPath)
  await confirmJobDidNotRunSynchronously(projectPath, testFileName)
  const job = await confirmJobsWereScheduled(testFileLocation, testFileData)
  const reportFilesBefore = getReportFiles(projectPath)
  await jobsWorkoff()
  await confirmJobsRan(
    projectPath,
    testFileName,
    testFileLocation,
    testFileData,
    reportFilesBefore,
  )
  await confirmJobWasRemoved(job)
  await runCronJob(projectPath)

  console.log('\n✅ All tests passed 🎉')
}

async function runJobsSetup(projectPath: string) {
  console.log('\n❓ Testing: `yarn cedar setup jobs`')

  try {
    await $`yarn cedar setup jobs`
  } catch (error) {
    if (error instanceof ProcessOutput) {
      console.error("💥 Failed to run: 'yarn cedar setup jobs'")
      console.error(error.toString())
      process.exit(1)
    } else {
      throw error
    }
  }

  // Confirm job config file
  if (
    !projectFileExists({
      projectPath,
      filePath: 'api/src/lib/jobs.ts',
    })
  ) {
    console.error("💥 Expected file 'api/src/lib/jobs.ts' not found")
    process.exit(1)
  }
  console.log('Confirmed: job config file exists')

  const jobsPath = path.join(projectPath, 'api/src/lib/jobs.ts')
  const jobsTs = fs.readFileSync(jobsPath, 'utf8')

  if (!/import \{.*JobManager.*\} from ['"]@cedarjs\/jobs['"]/.test(jobsTs)) {
    console.error(
      "💥 Expected import from '@cedarjs/jobs' not found in 'api/src/lib/jobs.ts'",
    )
    process.exit(1)
  }

  if (
    !/adapter: ['"]prisma['"]/.test(jobsTs) ||
    !/queue: ['"]\*['"]/.test(jobsTs) ||
    !jobsTs.includes('sleepDelay: 5')
  ) {
    console.error("💥 Expected config not found in 'api/src/lib/jobs.ts'")
    process.exit(1)
  }

  console.log('Action: Altering the JobManager config to poll more often')
  const updatedJobsTs = jobsTs.replace('sleepDelay: 5', 'sleepDelay: 1')

  fs.writeFileSync(jobsPath, updatedJobsTs, 'utf8')

  // Confirm jobs directory
  if (
    !projectDirectoryExists({
      projectPath,
      directoryPath: 'api/src/jobs',
    })
  ) {
    console.error("💥 Expected directory 'api/src/jobs' not found")
    process.exit(1)
  }
  console.log('Confirmed: jobs directory')

  // Confirm jobs dependency in api package.json
  const apiPackageJson = JSON.parse(
    fs.readFileSync(path.join(projectPath, 'api/package.json'), 'utf-8'),
  )
  if (!apiPackageJson.dependencies['@cedarjs/jobs']) {
    console.error(
      "💥 Expected dependency '@cedarjs/jobs' not found in 'api/package.json'",
    )
    process.exit(1)
  }
  console.log('Confirmed: jobs dependency in api package.json')
}

async function migrateDatabase(projectPath: string) {
  console.log('\n❓ Testing: `yarn cedar prisma migrate dev`')
  try {
    await $`yarn cedar prisma migrate dev --name e2e-background-jobs`
  } catch (error) {
    if (error instanceof ProcessOutput) {
      console.error("💥 Failed to run: 'yarn cedar prisma migrate dev'")
      console.error(error.toString())
      process.exit(1)
    } else {
      throw error
    }
  }

  // Confirm the prisma model exists
  console.log('Action: Adding scripts to get information from the database')
  const jobsScriptPath = path.join(projectPath, 'scripts/jobs.ts')
  fs.writeFileSync(jobsScriptPath, JOBS_SCRIPT)
  const prismaScriptPath = path.join(projectPath, 'scripts/prisma.ts')
  fs.writeFileSync(prismaScriptPath, PRISMA_SCRIPT)
}

async function confirmPrismaModelExists() {
  console.log('\n❓ Testing: the prisma model exists in the database')

  const prismaData = (await $`yarn cedar exec prisma --silent`).toString()

  try {
    const { name } = JSON.parse(prismaData)

    if (name !== 'BackgroundJob') {
      console.error('💥 Expected model not found in the database')
      process.exit(1)
    }

    console.log('Confirmed: prisma model exists')
  } catch (error) {
    console.error('💥 Error: Failed to parse prisma script output')
    console.error(prismaData)
    console.error(error?.toString())
    process.exit(1)
  }
}

async function generateJob(
  projectPath: string,
  testFileLocation: string,
  testFileData: string,
) {
  console.log('\n❓ Testing: `yarn cedar generate job SampleJob`')
  try {
    await $`yarn cedar generate job SampleJob`
  } catch (error) {
    if (error instanceof ProcessOutput) {
      console.error("💥 Failed to run: 'yarn cedar generate job SampleJob'")
      console.error(error.toString())
      process.exit(1)
    } else {
      throw error
    }
  }

  // Confirm the job file exists
  const expectedFiles = [
    'api/src/jobs/SampleJob/SampleJob.ts',
    'api/src/jobs/SampleJob/SampleJob.test.ts',
    'api/src/jobs/SampleJob/SampleJob.scenarios.ts',
  ]
  for (const file of expectedFiles) {
    if (!projectFileExists({ projectPath, filePath: file })) {
      console.error(`💥 Expected file '${file}' not found`)
      process.exit(1)
    }
  }

  console.log('Action: Altering the job to perform some test logic')
  const jobPath = path.join(projectPath, 'api/src/jobs/SampleJob/SampleJob.ts')
  let jobContents = fs.readFileSync(jobPath, 'utf8')
  jobContents = jobContents.replace(`async ()`, SAMPLE_JOB_PERFORM_ARGS)
  jobContents = jobContents.replace(
    `jobs.logger.info('SampleJob is performing...')`,
    SAMPLE_JOB_PERFORM_BODY,
  )
  fs.writeFileSync(jobPath, jobContents)

  console.log('Action: Adding a function to trigger scheduling a job')
  const functionPath = path.join(projectPath, 'api/src/functions/run.ts')
  fs.writeFileSync(functionPath, SAMPLE_FUNCTION)

  console.log('Action: Running `yarn cedar serve api`')
  await $`yarn cedar build api @my-org/validators`
  const apiServer = $`yarn cedar serve api`.nothrow()

  // Wait for the api server to start
  await new Promise((resolve) => {
    apiServer.stdout.on('data', (data) => {
      if (data.includes('API server listening at')) {
        resolve(null)
      }
    })
  })

  console.log('Action: Triggering the function')
  await fetch(`http://localhost:8911/run`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      location: testFileLocation,
      data: testFileData,
    }),
  })

  console.log('Action: Stopping the api server')
  await apiServer.kill('SIGKILL')
}

async function generateCronJob(projectPath: string) {
  console.log('\n❓ Testing: Manually create cron job')

  console.log('Action: Writing a sample cron job')
  fs.mkdirSync(path.join(projectPath, 'api/src/jobs/SampleCronJob'), {
    recursive: true,
  })
  fs.writeFileSync(
    path.join(projectPath, 'api/src/jobs/SampleCronJob/SampleCronJob.ts'),
    SAMPLE_CRON_JOB,
  )
}

async function scheduleCronJob(projectPath: string) {
  console.log('\n❓ Testing: Schedule cron job')
  console.log('Action: Adding a script to schedule the cron job')
  const scriptPath = path.join(projectPath, 'scripts/scheduleCronJob.ts')
  fs.writeFileSync(scriptPath, SCHEDULE_CRON_JOB_SCRIPT)

  console.log('Action: Building the api side')
  await $`yarn cedar build api @my-org/validators`

  console.log('Action: Running script')
  await $`yarn cedar exec scheduleCronJob`
}

async function confirmJobDidNotRunSynchronously(
  projectPath: string,
  testFileName: string,
) {
  console.log('\n❓ Testing: Confirming the job did not run synchronously')
  if (
    projectFileExists({
      projectPath,
      filePath: testFileName,
    })
  ) {
    console.error('💥 Expected file to not exist yet')
    process.exit(1)
  }
  console.log('Confirmed: job did not run synchronously')
}

async function confirmJobsWereScheduled(
  testFileLocation: string,
  testFileData: string,
) {
  console.log(
    '\n❓ Testing: Confirming the jobs were scheduled into the database',
  )

  const rawJobs = (await $`yarn cedar exec jobs --silent`).toString()
  let dataJob = undefined
  let cronJob = undefined

  try {
    const jobs: Job[] = JSON.parse(rawJobs)

    if (!jobs?.length) {
      console.error('💥 Expected job not found in the database')
      process.exit(1)
    }

    dataJob = jobs[0]
    cronJob = jobs[1]

    if (
      !dataJob?.runAt ||
      typeof dataJob.cron === 'undefined' ||
      typeof (dataJob as any).shouldBeUndefined !== 'undefined'
    ) {
      console.log('dataJob', dataJob)
      console.error('💥 Data job does not have the expected properties')
      process.exit(1)
    }

    if (
      !cronJob?.runAt ||
      !cronJob?.cron ||
      typeof (cronJob as any).shouldBeUndefined !== 'undefined'
    ) {
      console.log('cronJob', cronJob)
      console.error('💥 Cron job does not have the expected properties')
      process.exit(1)
    }

    console.log('Confirmed: jobs have expected properties')

    const handler = JSON.parse(dataJob?.handler ?? '{}')
    const args = handler.args ?? []

    if (args[0] !== testFileLocation || args[1] !== testFileData) {
      console.error('💥 Expected data job arguments do not match')
      process.exit(1)
    }

    console.log('Confirmed: data job was scheduled into the database')
  } catch (error) {
    console.error(
      '💥 Error: Failed to confirm data job was scheduled into the database',
    )
    console.error(rawJobs)
    console.error(error)
    process.exit(1)
  }

  return dataJob
}

async function jobsWorkoff() {
  console.log('\n❓ Testing: `yarn cedar jobs workoff`')

  try {
    const { stdout } = await $`yarn cedar jobs workoff`

    // Shows which jobs ran, and when, if a later check fails
    console.log()
    console.log()
    console.log('--- workoff output start')
    console.log()
    console.log()
    console.log(stdout)
    console.log()
    console.log()
    console.log('--- workoff output end')
    console.log()
    console.log()

    if (!stdout.includes('Starting 1 worker')) {
      console.error('💥 Error: Failed to start worker')
      console.error(stdout)
      process.exit(1)
    }

    console.log('Confirmed: worker started')

    if (!stdout.includes('Started job')) {
      console.error('💥 Error: Failed to start job')
      console.error(stdout)
      process.exit(1)
    }

    console.log('Confirmed: job started')

    if (!stdout.includes('Worker finished, shutting down')) {
      console.error('💥 Error: Worker did not finish')
      console.error(stdout)
      process.exit(1)
    }

    console.log('Confirmed: worker finished')
  } catch (error) {
    if (error instanceof ProcessOutput) {
      console.error('💥 Failed to run: `yarn cedar jobs workoff`')
      console.error(error.toString())
      process.exit(1)
    } else {
      throw error
    }
  }
}

async function confirmJobsRan(
  projectPath: string,
  testFileName: string,
  testFileLocation: string,
  testFileData: string,
  reportFilesBefore: string[] = [],
) {
  console.log('\n❓ Testing: Confirming the jobs ran')

  if (
    !projectFileExists({
      projectPath,
      filePath: testFileName,
    })
  ) {
    console.error('💥 Expected data file not found')
    process.exit(1)
  }

  const fileContents = fs.readFileSync(testFileLocation, 'utf8')
  if (fileContents !== testFileData) {
    console.error('💥 Expected data file contents do not match')
    process.exit(1)
  }
  console.log('Confirmed: data job ran')

  const reportFilesAfter = getReportFiles(projectPath)

  const newReportFiles = reportFilesAfter.filter(
    (file) => !reportFilesBefore.includes(file),
  )
  const nbrOfReports = newReportFiles.length

  // `workoff` runs until no job is due. The cron job is due every second, so it
  // runs once more each time a new second starts before the worker is done. A
  // run is never due in the same second as the run before it, so two reports
  // from the same second mean that one scheduled run was executed twice.
  const reportSeconds = newReportFiles.map((file) => file.split('.')[0])
  const hasDuplicateRuns = new Set(reportSeconds).size !== nbrOfReports

  if (nbrOfReports === 0 || hasDuplicateRuns) {
    console.log()
    console.log('--- Cron job report files before workoff:')
    console.log(
      reportFilesBefore.map((f) => ' - ' + f).join('\n') || '  (none)',
    )
    console.log()
    console.log('--- Cron job report files after workoff:')
    console.log(reportFilesAfter.map((f) => ' - ' + f).join('\n') || '  (none)')
    console.log()
    console.error(
      '💥 Expected at least 1 new cron job report after workoff, and at most ' +
        '1 per second, but found',
      nbrOfReports,
    )
    process.exit(1)
  }
  console.log('Confirmed: cron job ran')
}

async function confirmJobWasRemoved(job: Job) {
  console.log('\n❓ Testing: Confirming the job was removed from the database')

  const rawJobsAfter = (await $`yarn cedar exec jobs --silent`).toString()
  const jobsAfter: Job[] = JSON.parse(rawJobsAfter)
  const jobAfter = jobsAfter.find((j) => j.id === job.id)

  if (jobAfter) {
    console.error('💥 Job found in the database. It should have been removed')
    process.exit(1)
  }

  console.log('Confirmed: job was removed from the database')
}

async function runCronJob(projectPath: string) {
  console.log('\n❓ Testing: Cron Job')

  const rawJobsAfter = (await $`yarn cedar exec jobs --silent`).toString()
  const jobsAfter: Job[] = JSON.parse(rawJobsAfter)
  const cronJob = jobsAfter.find((j) => {
    const handler = JSON.parse(j.handler)
    return handler.name === 'SampleCronJob'
  })

  if (!cronJob) {
    console.error('💥 Cron job not found in the database')
    process.exit(1)
  }

  console.log('Confirmed: cron job exists in the database')

  const runAt = new Date(cronJob.runAt ?? 0).toISOString().slice(11, 19)
  const nowMs = Date.now()
  const now = new Date(nowMs).toISOString().slice(11, 19)
  const delta = new Date(cronJob.runAt ?? 0).getTime() - nowMs
  console.log(`Confirmed: cron job scheduled to run at ${runAt}`)
  console.log(`           It is now ${now} (delta: ${delta}ms)`)

  const reportFilesBefore = getReportFiles(projectPath)

  try {
    const { stdout, stderr } = await $`yarn cedar jobs work`
      .nothrow()
      .quiet()
      // 3600 was enough of a timeout locally, but I had to increase it for CI
      .timeout(9600)

    if (!stdout.includes('SampleCronJob: Writing report to')) {
      console.error("💥 Error: Couldn't find expected output")
      console.error(stdout)
      console.error(stderr)
      process.exit(1)
    }

    console.log('Confirmed: expected output found')
  } catch (error) {
    console.error('💥 Failed to run: `yarn cedar jobs work`')
    if (!!error && typeof error === 'object') {
      console.error(error.toString())
    }
    process.exit(1)
  }

  const nbrOfNewReports =
    getReportFiles(projectPath).length - reportFilesBefore.length

  // More than one, to confirm that the job is rescheduled after it has run
  if (nbrOfNewReports < 2) {
    console.error(
      '💥 Expected at least 2 new cron job reports, but found',
      nbrOfNewReports,
    )
    process.exit(1)
  }

  console.log(`Confirmed: ${nbrOfNewReports} new reports found`)
}

function getReportFiles(projectPath: string) {
  return fs
    .readdirSync(projectPath)
    .filter((file) => /^report-.*\.txt$/.test(file))
}

main()
