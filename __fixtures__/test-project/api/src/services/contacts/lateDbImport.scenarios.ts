export const standard = defineScenario({
  contact: {
    one: { data: { name: 'String', email: 'foo@bar.com', message: 'String' } },
    two: { data: { name: 'String', email: 'foo@bar.com', message: 'String' } },
  },
})

export type StandardScenario = typeof standard
