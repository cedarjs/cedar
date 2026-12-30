export const standard = defineScenario({
  post: {
    one: {
      data: {
        title: 'String84',
        body: 'String',
        author: {
          create: {
            email: 'foo9@bar.com',
            hashedPassword: 'String',
            fullName: 'String',
            salt: 'String',
          },
        },
      },
    },
    two: {
      data: {
        title: 'String369',
        body: 'String',
        author: {
          create: {
            email: 'foo23@bar.com',
            hashedPassword: 'String',
            fullName: 'String',
            salt: 'String',
          },
        },
      },
    },
  },
})

export type StandardScenario = typeof standard
