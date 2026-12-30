---
description: How to deploy a Cedar app to AWS via Flightcontrol
---

# Deploy to AWS with Flightcontrol

[Flightcontrol](https://www.flightcontrol.dev?ref=redwood) enables any developer to deploy to AWS without being a wizard. It's extremely easy to use but lets you pop the hood and leverage the raw power of AWS when needed. It supports servers, static sites, and databases which makes it a perfect fit for hosting scalable Cedar apps.

## Flightcontrol Deploy Setup

1. In your project, run the command `yarn cedar setup deploy flightcontrol --database=YOUR_DB_TYPE` where YOUR_DB_TYPE is `mysql` or `postgresql`
2. Commit the changes and push to github.
3. If you don't have an account, sign up at [app.flightcontrol.dev/signup](https://app.flightcontrol.dev/signup?ref=redwood).
4. Create a new project.
   1. Connect your GitHub account and select your repo.
   2. Click the Cedar preset
   3. Click "Create project" (do not add services to the UI during this step, the flightcontrol.json you added will be used for service config)
5. After project is created, add your env vars under Environment Settings.
   1. If using dbAuth, add the session secret key env variable in the Flightcontrol dashboard, and set `SITE_URL` to [the address of your site](./introduction.md#the-address-of-your-site).

If you have _any_ problems or questions, Flightcontrol is very responsive. [See their support options](https://www.flightcontrol.dev/docs/troubleshooting/contacting-support).
