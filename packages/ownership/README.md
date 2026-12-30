# @cedarjs/ownership

A Prisma client extension for Cedar apps where every row belongs to one user. It
makes queries only reach the rows of the signed-in user.

Set it up with `yarn cedar setup ownership`, and see
[the docs](https://cedarjs.com/docs/ownership).

For data that several people work with, use `@cedarjs/tenancy` instead.

`@cedarjs/ownership/scoping` is what the two packages share. It's internal, and
can change in any release.
