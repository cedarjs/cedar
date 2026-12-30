---
sidebar_label: Self-hosted (dbAuth)
---

# Self-hosted Authentication (dbAuth)

Cedar's own **dbAuth** provides several benefits:

- Use your own database for storing user credentials
- Use your own login, signup and forgot password pages (or use Cedar's pre-built ones)
- Customize login session length
- No external dependencies
- No user data ever leaves your servers
- No additional charges/limits based on number of users
- No third party service outages affecting your site

And potentially one large drawback:

- Use your own database for storing user credentials

However, we're following best practices for storing these credentials:

1. Users' passwords are [salted and hashed](https://auth0.com/blog/adding-salt-to-hashing-a-better-way-to-store-passwords/) with scrypt before being stored, with settings that [OWASP recommends](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt)
2. Plaintext passwords are never stored anywhere, and only transferred between client and server during the login/signup phase (and hopefully only over HTTPS)
3. Our logger scrubs sensitive parameters (like `password`) before they are output
4. We only store the hashes of reset tokens

Even if you later decide you want to let someone else handle your user data for you, dbAuth is a great option for getting up and running quickly (we even have a generator for creating basic login and signup pages for you).

## How It Works

dbAuth relies on good ol' fashioned cookies to determine whether a user is logged in or not. On an attempted login, a serverless function on the api-side checks whether a user exists with the given username (internally, dbAuth refers to this field as _username_ but you can use anything you want, like an email address). If a user with that username is found, does their salted and hashed password match the one in the database?

If so, an [HttpOnly](https://owasp.org/www-community/HttpOnly), [Secure](https://owasp.org/www-community/controls/SecureCookieAttribute), [SameSite](https://owasp.org/www-community/SameSite) cookie (dbAuth calls this the "session cookie") is sent back to the browser containing the ID of the user. The content of the cookie is a simple string, but encrypted and authenticated (AES-256-GCM) with a secret key (more on that later). That means a user can neither read nor modify the contents of the cookie.

When the user makes a GraphQL call, we decrypt the cookie, and make sure that the session it belongs to hasn't been [ended](#ending-sessions) and that the user ID contained within still exists in the database. If so, the request is allowed to proceed.

If there are any shenanigans detected (the cookie has been modified or can't be decrypted properly, or the user ID found in the cookie does not exist in the database) the user is immediately logged out by expiring the session cookie.

## Setup

A single CLI command will get you everything you need to get dbAuth working, minus the actual login/signup pages:

```bash
yarn cedar setup auth dbAuth
```

You will be asked if you want to let users log in with **passkeys**. Passkeys use WebAuthn, an open standard for allowing authentication from devices like TouchID, FaceID, USB fingerprint scanners, and more. If you think you want to use passkeys, enter `y` at this prompt and read on configuration options.

You can also add passkeys to an existing dbAuth install. [Read more about passkeys below](#passkeys).

You will also be asked if users should be able to log in and sign up with a link that you send by email. Your app needs a way to send emails for this. Read more about it in [Email Links](#email-links).

Read the post-install instructions carefully as they contain instructions for adding database fields for the hashed password and salt, as well as how to configure the auth serverless function based on the name of the table that stores your user data. Here they are, but could change in future releases (these do not include the additional WebAuthn required options, make sure you get those from the output of the `setup` command):

> You will need to add a couple of fields to your User table in order to store a hashed password and salt:
>
> ```
> model User {
>   id                  String  @id @default(uuid(7))
>   email               String  @unique
>   hashedPassword      String    // <─┐
>   salt                String    // <─┼─ add these lines
>   resetToken          String?   // <─┤
>   resetTokenExpiresAt DateTime? // <─┘
> }
> ```
>
> You will also need a `UserSession` model. dbAuth keeps track of where your users are logged in with it, so that sessions can be ended. See [Ending Sessions](#ending-sessions) for what it looks like.
>
> If you already have existing user records you will need to provide a default value or Prisma complains, so change those to:
>
> ```
>   hashedPassword String @default("")
>   salt           String @default("")
> ```
>
> You'll need to let Cedar know what field you're using for your users' `id` and `username` fields In this case we're using `id` and `email`, so update those in the `authFields` config in `/api/src/functions/auth.js` (this is also the place to tell Cedar if you used a different name for the `hashedPassword` or `salt` fields):
>
> ```
> authFields: {
>   id: 'id',
>   username: 'email',
>   hashedPassword: 'hashedPassword',
>   salt: 'salt',
>   resetToken: 'resetToken',
>   resetTokenExpiresAt: 'resetTokenExpiresAt',
> },
> ```
>
> To get the actual user that's logged in, take a look at `getCurrentUser()` in `/api/src/lib/auth.js`. We default it to something simple, but you may use different names for your model or unique ID fields, in which case you need to update those calls (instructions are in the comment above the code).
>
> Finally, we created a `SESSION_SECRET` environment variable for you in `.env`. This value should NOT be checked into version control and should be unique for each environment you deploy to. If you ever need to log everyone out of your app at once change this secret to a new value. To create a new secret, run:
>
> ```
> yarn cedar g secret
> ```
>
> Need simple Login, Signup and Forgot Password pages? Of course we have a generator for those:
>
> ```
> yarn cedar generate dbAuth
> ```

Note that if you change the fields named `hashedPassword` and `salt`, and you have some verbose logging in your app, you'll want to scrub those fields from appearing in your logs. See the [Redaction](logger.md#redaction) docs for info.

Renaming these fields also means the SDL and scaffold generators no longer recognize them: by default the generators exclude `hashedPassword`, `salt`, `resetToken`, `resetTokenExpiresAt`, `passkeyChallenge` and `passkeyUserHandle` (by name) from generated SDL, forms and cells, so they can't leak through your GraphQL API. Relations to the `UserSession`, `UserCredential`, `OAuth` and `EmailLink` models are excluded too. (`salt` is only excluded when the model has at least one of the other auth fields too.) If you rename them, make sure to remove your renamed fields from everything you generate for the model yourself — the SDL as well as any scaffolded forms, cells and display pages.

## Scaffolding Login/Signup/Forgot Password Pages

If you don't want to create your own login, signup, forgot password, reset password and change password pages from scratch we've got a generator for that:

```bash
yarn cedar g dbAuth
```

Once again you will be asked if you want to let users log in with passkeys. If so, enter `y` and follow the setup instructions.

You also get a page where logged in users see [where they are logged in](#listing-and-ending-sessions), if your app saves sessions, and one where they [manage their passkeys](#managing-passkeys), if you include passkeys. If your app uses [email links](#email-links), you get the page that the links go to as well.

The default routes will make them available at `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/change-password`, `/devices`, `/passkeys` and `/email-link` but that's easy enough to change. Again, check the post-install instructions for one change you need to make to those pages: where to redirect the user to once their login/signup is successful.

If you'd rather create your own, you might want to start from the generated pages anyway as they'll contain the other code you need to actually submit the login credentials or signup fields to the server for processing.

### Password Managers and Usernames

Password managers need to know which account a password is for. The forms for resetting a password, changing it, and confirming who you are only ask for passwords, so the generated pages include the username in a hidden field:

- The Reset Password page gets it from `validateResetToken()`, which returns the fields in [`allowedUserFields`](#alloweduserfields). `email` is one of them by default.
- The Change Password and Passkeys pages get it from `currentUser`. `getCurrentUser()` in `api/src/lib/auth.js` only returns `id` by default. Add `email` to its `select` to get the hidden field:

  ```js title="api/src/lib/auth.js"
  return await db.user.findUnique({
    where: { id: session.id },
    // highlight-next-line
    select: { id: true, email: true },
  })
  ```

If your users log in with something other than `email`, change the field name in the pages, and add your field in the same two places.

## Configuration

Almost all config for dbAuth lives in `api/src/functions/auth.js` in the object you give to the `DbAuthHandler` initialization. The comments above each key will explain what goes where. Here's an overview of the more important options:

### allowedUserFields

```javascript
allowedUserFields: ['id', 'email']
```

Most of the auth handlers accept a `user` argument that you can reference in the body of the function. These handlers also sometimes return that `user` object. As a security measure, `allowedUserFields` defines the only properties that will be available in that object so that sensitive data isn't accidentally leaked by these handlers to the client.

:::info

The `signup` handler returns to the client whatever data is returned from it, which can be used to display something like the email address that a verification email was just sent to. Without `allowedUserFields` it would be very easy to include the user's `hashedPassword` and `salt` in that response (just return `user` from those handlers) and then any customer could open the Web Inspector in their browser and see those values in plain text!

:::

`allowedUserFields` is defaulted to `id` and `email` but you can add any property on `user` to that list.

### passwords.enabled

Set this to `false` if your users only log in with passkeys, [email links](#email-links) or [OAuth](#oauth). Defaults to `true`.

```javascript
passwords: {
  enabled: false
},
// Used for passkeys and OAuth
login: {
  handler: (user) => user,
  expires: 60 * 60 * 24 * 365,
},
signup: {
  handler: ({ username, hashedPassword, salt, passkey }) => {
    // ...
  },
}
```

dbAuth then refuses everything that uses a password: logging in, signing up with a password, forgot, reset and change password, and [confirming who you are](#confirming-who-the-user-is) with a password. Leave out the `forgotPassword`, `resetPassword` and `changePassword` options. In TypeScript, the type for these options is `DbAuthHandlerOptionsWithoutPasswords`.

If you use OAuth, pass the same `passwords` object to `OAuthHandler`. A password then doesn't count as a way to log in, so users can't unlink their last provider.

Users can't get back into their account with the forgot password flow, so give them some other way if they lose their passkey, like [email links](#email-links).

[`yarn cedar g dbAuth`](#scaffolding-loginsignupforgot-password-pages) looks for this option in `api/src/functions/auth`. When passwords are turned off, the login, signup and passkeys pages have no password fields, and the pages for forgot, reset and change password aren't generated. If you already have pages with password fields, generate them again with `--force`, which overwrites the changes you've made to them. Then delete the forgot, reset and change password pages and their routes.

### login.beforeLookup()

Called with the `username` that someone tries to log in with, before dbAuth looks for the user. Throw an error to stop the login. `logIn()` returns the message in `error`, and `login_rejected` in [`errorCode`](#telling-errors-apart). Use it to [limit the number of attempts](#limiting-attempts):

```javascript
login: {
  beforeLookup: async ({ username }) => {
    if (username) {
      await limitAttempts('login', username)
    }
  }
}
```

It's also called for [passkey](#signing-in-with-a-passkey) logins. `username` is `undefined` then, because the passkey tells who the user is. It isn't called for [OAuth](#oauth) logins, or when someone uses an [email link](#email-links).

### login.handler()

If you want to do something other than immediately let a user log in if their credentials are correct, you can add additional logic in `login.handler()`. For example, if a user's credentials are correct, but they haven't verified their email address yet, you can throw an error in this function with the appropriate message and then display it to the user. If the login should proceed, simply return the user that was passed as the first argument to the function:

```javascript
login: {
  handler: (user) => {
    if (!user.verified) {
      throw new Error('Please validate your email first!')
    } else {
      return user
    }
  }
}
```

The second argument is an object with `emailConfirmed`. It's `true` if the user logs in with an [email link](#email-links) to the address they have as their username, which shows that the address is theirs. It's `false` for all other logins, also with a link to a [backup address](#backup-addresses).

The function is called every time an existing user logs in, whichever way they do it. What happens when it throws depends on how they log in:

| Login                                 | When `login.handler()` throws                                                                                                                                        |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Username and password                 | `logIn()` returns the message in `error`, and `login_rejected` in [`errorCode`](#telling-errors-apart).                                                              |
| [Passkey](#signing-in-with-a-passkey) | `logIn({ passkey: true })` returns the same.                                                                                                                         |
| [Email link](#email-links)            | `logIn({ emailLinkToken })` returns the same. The link is used up.                                                                                                   |
| [OAuth](#oauth)                       | The browser is redirected to `redirects.error` with the [`login_rejected`](#error-codes) code. The message isn't sent to the browser, but it's logged on the server. |

It isn't called for the automatic logins after a signup or a password reset. Use [`signup.handler()`](#signuphandler) and [`resetPassword.handler()`](#resetpasswordhandler) to control those. If you use `login.handler()` to keep someone out, make sure that `resetPassword.handler()` returns `false` for them, or they can get in by resetting their password.

### signup.enabled

Allow users to sign up. Defaults to true. Needs to be explicitly set to false to disable the flow.

```javascript
signup: {
  enabled: false
}
```

### signup.beforeLookup()

Called with the `username` that someone tries to sign up with, before dbAuth checks if it's taken. Throw an error to stop the signup. `signUp()` returns the message in `error`. Use it to [limit the number of attempts](#limiting-attempts).

When someone [signs up with a passkey](#signing-up-with-a-passkey) it's called twice, because dbAuth checks the username both before and after the browser creates the passkey.

### signup.handler()

This function should contain the code needed to actually create a user in your database. You will receive a single argument which is an object with all of the fields necessary to create the user (`username`, `hashedPassword` and `salt`) as well as any additional fields you included in your signup form in an object called `userAttributes`:

```javascript
signup: {
  handler: ({ username, hashedPassword, salt, userAttributes }) => {
    return db.user.create({
      data: {
        email: username,
        hashedPassword: hashedPassword,
        salt: salt,
        name: userAttributes.name,
      },
    })
  }
}
```

If users can [sign up with a passkey](#signing-up-with-a-passkey), the handler also gets a `passkey` to save. If they can sign up with an [email link](#new-users), it gets `emailConfirmed`.

Before `signup.handler()` is invoked, dbAuth will check that the username is unique in the database and throw an error if not.

There are three things you can do within this function depending on how you want the signup to proceed:

1. If everything is good and the user should be logged in after signup: return the user you just created
2. If the user is safe to create, but you do not want to log them in automatically: return a string, which will be returned by the `signUp()` function you called after destructuring it from `useAuth()` (see code snippet below)
3. If the user should _not_ be able to sign up for whatever reason: throw an error in this function with the message to be displayed

You can deal with case #2 by doing something like the following in a signup component/page:

```jsx
const { signUp } = useAuth()

const onSubmit = async (data) => {
  const response = await signUp({ ...data })

  if (response.message) {
    toast.error(response.message) // user created, but not logged in
  } else {
    toast.success('Welcome!') // user created and logged in
    navigate(routes.dashboard())
  }
}
```

### signup.passwordValidation()

This function is used to validate that a new password meets certain criteria. It's called when a user signs up, resets their password or changes it, so users with an existing password can still log in if you make the criteria stricter. The function that `yarn cedar setup auth dbAuth` generates requires at least 15 characters, which is what [OWASP recommends](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#implement-proper-password-strength-controls) for logins without multi-factor authentication. OWASP also recommends against rules about which kinds of characters a password has to contain.

If you leave the function out, any password is valid as long as it isn't blank or made up of only spaces.

If the password is valid, return `true`. Otherwise, throw the `PasswordValidationError` along with a (optional) message explaining why:

```javascript
signup: {
  passwordValidation: (password) => {
    if (password.length < 15) {
      throw new PasswordValidationError(
        'Password must be at least 15 characters long'
      )
    }

    return true
  }
}
```

The function can be async, for example to look up the password in a list of leaked passwords. If the lookup itself fails, any error you don't catch stops the user from setting the password.

For the best user experience you should include the same checks on the client side and avoid the roundtrip to the server altogether if the password is invalid. However, having the checks here makes sure that someone can't submit a user signup programmatically and skirt your password requirements.

### forgotPassword.enabled

Allow users to request a new password via a call to `forgotPassword`. Defaults to true. Needs to be explicitly set to false to disable the flow.
When disabling this flow you probably want to disable `resetPassword` as well.

```javascript
forgotPassword: {
  enabled: false
}
```

### forgotPassword.beforeLookup()

Called with the `username` from the Forgot Password page, before dbAuth looks for the user. Throw an error to stop the request, so that no email is sent. `forgotPassword()` returns the message in `error`. Use it to [limit the number of attempts](#limiting-attempts).

### forgotPassword.handler()

This handler is invoked if a user is found with the username/email that they submitted on the Forgot Password page, and that user will be passed as the first argument. The second argument is the reset token. Inside this function is where you'll send the user a link to reset their password—via an email is most common. The link will, by default, look like:

```
https://example.com/reset-password?resetToken=${resetToken}
```

The generated handler uses [`getSiteUrl()`](#the-address-of-your-site) for the first part of the link.

If you changed the path to the Reset Password page in your routes you'll need to change it here.

> Make sure to use the token from the second argument. The user table only has a hash of it, and `user` only has the fields listed in [`allowedUserFields`](#alloweduserfields).

The browser gets the same answer whether the user exists or not, so that nobody can use the page to find out who has an account. This means that:

- `forgotPassword()` from `useAuth()` resolves with an empty object. What you return from the handler isn't used.
- If the handler throws, for example because the email couldn't be sent, the error is only logged on the server. To show a message like "Too many attempts", throw it in [`forgotPassword.beforeLookup()`](#forgotpasswordbeforelookup) instead. It's called for all usernames.
- The answer takes longer for a user who exists if the handler waits for the email to be sent. Send it from a [background job](../background-jobs.md) to make the difference small.

The handler that the setup command generates prints the link in the terminal during development. In production it throws an error until you replace it with code that sends the link.

### forgotPassword.expires

How long a reset link works, in seconds. The setup command sets it to 24 hours.

### resetPassword.enabled

Allow users to reset their password via a code from a call to `forgotPassword`. Defaults to true. Needs to be explicitly set to false to disable the flow.
When disabling this flow you probably want to disable `forgotPassword` as well.

```javascript
resetPassword: {
  enabled: false
}
```

### resetPassword.handler()

This handler is invoked after the password has been successfully changed in the database. Returning something truthy (like `return user`) will automatically log the user in after their password is changed. If you'd like to return them to the login page and make them log in manually, `return false` and redirect the user in the Reset Password page.

[`login.handler()`](#loginhandler) isn't called for this automatic login. If you use it to keep users out, return `false` for them here as well.

Users who need a code to log in are never logged in automatically. See [Two-Factor Login](#two-factor-login).

### changePassword

Lets a user who is already logged in change their password by entering their current password along with the new one. This is a different flow from `forgotPassword`/`resetPassword`: a reset proves that the user controls their email inbox, while a change proves that they know their current password. Requiring the current password means that someone who gets hold of a logged in session (an unlocked device, a leaked session cookie) can't use it to lock the real owner out of their account.

`DbAuthHandler` requires a `changePassword` option, just like `login`, `signup`, `forgotPassword` and `resetPassword`. Apps set up with `yarn cedar setup auth dbAuth` get it in `api/src/functions/auth.js`:

```javascript
const changePasswordOptions = {
  handler: (user) => {
    // Let the user know that their password was changed
    return true
  },
  allowReusedPassword: false,
  errors: {
    currentPasswordRequired: 'Current password is required',
    newPasswordRequired: 'New password is required',
    incorrectCurrentPassword: 'Current password is incorrect',
    passwordNotSet:
      'This account does not have a password. Use "Forgot password" to set one',
    reusedPassword: 'Must choose a new password',
  },
}

const authHandler = new DbAuthHandler(event, context, {
  // ...
  changePassword: changePasswordOptions,
})
```

On the web side, call `changePassword()` from `useAuth()`:

```javascript
const { changePassword } = useAuth()

const response = await changePassword({
  currentPassword: 'hunter2',
  newPassword: 'correct horse battery staple',
})

if (response.error) {
  // show the error to the user
}
```

When the user is logged in and `currentPassword` matches their stored password, the new password is checked with [`signup.passwordValidation()`](#signuppasswordvalidation), hashed with a new salt and saved. Any outstanding reset token from a `forgotPassword` request is cleared at the same time, so an older password reset link can't be used to overwrite the password that was just chosen.

`yarn cedar g dbAuth` generates a `ChangePasswordPage` at `/change-password`. The page sends users who aren't logged in to the login page. The api side refuses the request without a logged in session regardless, so you can also move the route inside a `<PrivateSet>` if you prefer. To generate only the Change Password page in an app that already has the other dbAuth pages, skip the rest:

```bash
yarn cedar g dbAuth --skip-devices --skip-forgot --skip-login --skip-reset --skip-signup
```

Accounts can exist without a password: users who signed up through [OAuth](#oauth), for example. For those, `changePassword()` returns the `passwordNotSet` error. They can set a password with the forgot password flow, and then log in with either.

### changePassword.enabled

Allow logged in users to change their password. Defaults to true. Needs to be explicitly set to false to disable the flow. `{ enabled: false }` on its own is a complete `changePassword` option for apps that don't offer the flow.

```javascript
changePassword: {
  enabled: false
}
```

### changePassword.handler()

This handler is invoked after the new password has been saved to the database, with the (sanitized) user as its argument. It's a good place to send the user an email letting them know their password was changed, so they can react if it wasn't them. Returning something truthy keeps the user logged in, with a freshly issued session cookie. Return `false` to log them out instead, and redirect them to the login page from the Change Password page.

If your app [saves sessions in the database](#ending-sessions), changing the password also ends the user's sessions in all other browsers and on all other devices.

### changePassword.allowReusedPassword

If `false` (the default) the new password must be different from the current one.

### usernameMatch

This configuration allows you to perform a case insensitive check on a username at the point of db check. You will need to provide the configuration of your choice for both signup and login.

```javascript
signup: {
  usernameMatch: 'insensitive'
}
```

```javascript
login: {
  usernameMatch: 'insensitive'
}
```

By default no setting is required. This is because each db has its own rules for enabling this feature. To enable please see the table below and pick the correct 'userMatchString' for your db of choice.

| DB                   | Default            | usernameMatchString | notes                                                                        |
| -------------------- | ------------------ | ------------------- | ---------------------------------------------------------------------------- |
| Postgres             | 'default'          | 'insensitive'       |                                                                              |
| MySQL                | 'case-insensitive' | N/A                 | turned on by default so no setting required                                  |
| MongoDB              | 'default'          | 'insensitive'       |
| SQLite               | N/A                | N/A                 | [Not Supported] Insensitive checks can only be defined at a per column level |
| Microsoft SQL Server | 'case-insensitive' | N/A                 | turned on by default so no setting required                                  |

### Cookie config

These options determine how the cookie that tracks whether the client is authorized is stored in the browser. The default configuration should work for most use cases. If you serve your web and api sides from different domains you'll need to make some changes: set `SameSite` to `None` and then add [CORS configuration](#cors-config).

```javascript
cookie: {
  attributes: {
    HttpOnly: true,
    Path: '/',
    SameSite: 'Lax',
    Secure: true,
    // Domain: 'example.com',
  },
  // name: 'session_%port%',
}
```

As shown above the cookie name defaults to `'session_%port%'` but can also be customized, where `%port%` will be replaced with the port the api server is running on.

### CORS config

If you're using dbAuth and your api and web sides are deployed to different domains then you'll need to configure CORS for both GraphQL in general and dbAuth. You'll also need to enable a couple of options to be sure and send/accept credentials in XHR requests. For more info, see the complete [CORS doc](cors.md#cors-and-authentication).

### trustedOrigins

To protect against CSRF, dbAuth rejects state-changing requests (any method other than `GET`) whose `Origin` header doesn't come from a trusted source. A request is trusted when any of the following is true:

- it has no `Origin` header at all (non-browser clients, like server-to-server calls, don't carry ambient cookies and aren't CSRF vectors)
- the browser marks it as same-origin with a `Sec-Fetch-Site` header, which current browsers do for `https` and `localhost`
- its `Origin` matches the host the request was sent to, which covers the standard Cedar setup where the web side proxies API requests through its own origin. This doesn't apply if the browser's `Sec-Fetch-Site` header says the request comes from another origin
- its `Origin` is listed in `trustedOrigins`
- its `Origin` is listed in [`cors.origin`](#cors-config)

Everything else is rejected with a 403 response. The GraphQL server has [the same protection](../graphql.md#csrf-prevention), with its own `trustedOrigins` option. If your web and api sides are on different domains and aren't already covered by `cors.origin`, list the web origin explicitly:

```javascript
trustedOrigins: ['https://app.example.com']
```

`trustedOrigins` also accepts a single string.

If a proxy sits in front of your api side (a load balancer, nginx, a CDN, or `cedar serve --ud`'s own web-to-api proxy), it should set both `X-Forwarded-Host` and `X-Forwarded-Proto` so dbAuth can resolve the request's real origin and scheme rather than the proxy's internal connection details. A plain-HTTP deployment behind a proxy that sets only `X-Forwarded-Host` (no `X-Forwarded-Proto`) needs to list its web origin in `trustedOrigins` explicitly, since an unconfirmed `http:` origin isn't trusted as same-host. dbAuth honors `X-Forwarded-Host` and `X-Forwarded-Proto` as supplied on the request, so a proxy that acts as your security boundary (the one terminating TLS, or the first hop clients can reach) must overwrite any client-supplied `X-Forwarded-*` headers with values it derives itself -- the default behavior of nginx's `proxy_set_header` and most CDNs -- rather than passing them through.

:::warning
Setting `cors: { origin: true, credentials: true }` reflects any request's `Origin` back in `Access-Control-Allow-Origin`, letting any website read authenticated responses from your api side. dbAuth's origin validation never treats `cors.origin: true` as trust, precisely because it's this misconfiguration. Apps using it must list their actual origins in `trustedOrigins` explicitly.
:::

### Where dbAuth reads the auth method

Every request to the auth function names the method it wants to call. The HTTP verb decides where dbAuth reads that name from:

- `GET` requests (`getToken`, `passkeyAuthOptions`, `passkeyConfirmOptions`, `passkeyCredentials` and `passkeyRegOptions`) name it once in the query string: `GET /auth?method=getToken`
- `POST` requests (all other methods, like `login`, `signup` and `resetPassword`) name it in the JSON body: `{ "method": "login", "username": "...", "password": "..." }`

A `method` in the other place is ignored, and a request without a valid method in the right place gets a 404 response.

Follow the same rule if you wrap the handler to do something for specific methods, like logging password resets. For a `POST` request, look only at `method` in the parsed body. The body of a Lambda event is base64-encoded when `event.isBase64Encoded` is `true`, so decode it before you parse it. The body of a Fetch `Request` can only be read once, so read it from `request.clone()`. To limit the number of attempts, use [`beforeLookup()`](#limiting-attempts) instead of a wrapper.

### Limiting Attempts

dbAuth doesn't limit how many times someone can try to log in, sign up or ask for a new password. Without a limit, someone can keep guessing a user's password, find out which usernames exist, or send a user lots of password reset emails.

`login`, `signup` and `forgotPassword` have a `beforeLookup()` option that you can use to add limits. It's called before dbAuth looks in the database, and the attempt stops if it throws an error. This example counts the attempts in your database. Start with a model for them:

```graphql title="api/db/schema.prisma"
model Attempt {
  key       String   @id
  count     Int
  expiresAt DateTime

  @@index([expiresAt])
}
```

Then add functions that count attempts, and that start over:

```ts title="api/src/lib/attempts.ts"
import { db } from 'src/lib/db'

const MAX_ATTEMPTS = 5
const WINDOW = 15 * 60 * 1000

const getKey = (action: string, username: string) =>
  `${action}:${username.trim().toLowerCase()}`

export const limitAttempts = async (action: string, username: string) => {
  const key = getKey(action, username)
  const now = Date.now()

  await db.attempt.deleteMany({ where: { expiresAt: { lte: new Date(now) } } })

  const { count } = await db.attempt.upsert({
    where: { key },
    create: { key, count: 1, expiresAt: new Date(now + WINDOW) },
    update: { count: { increment: 1 } },
  })

  if (count > MAX_ATTEMPTS) {
    throw new Error('Too many attempts. Please try again later')
  }
}

export const clearAttempts = async (action: string, username: string) => {
  await db.attempt.deleteMany({ where: { key: getKey(action, username) } })
}
```

And use them in the options for each method:

```ts title="api/src/functions/auth.ts"
const loginOptions: DbAuthHandlerOptions['login'] = {
  beforeLookup: async ({ username }) => {
    // Passkey logins don't have a username, and can't be guessed
    if (username) {
      await limitAttempts('login', username)
    }
  },
  handler: async (user) => {
    // Use the field that you've set as `authFields.username`
    await clearAttempts('login', user.email)

    return user
  },
  // ...
}

const forgotPasswordOptions: DbAuthHandlerOptions['forgotPassword'] = {
  beforeLookup: ({ username }) => limitAttempts('forgotPassword', username),
  // ...
}
```

Some things to think about when you choose your limits:

- A limit for each username doesn't stop someone who tries one common password for lots of users, or who signs up with a new username every time. Limit the attempts from each IP address too. You have the request in `event`, but how you get the IP address from it depends on where you deploy.
- Anyone can use up the attempts for someone else's username, and keep them from logging in with their password. Use a short time window, so that they don't have to wait for long.
- [Email links](#email-links) have a limit for each address, and a `beforeSend()` option for your own limits.
- Don't count attempts in a variable. Your app can run in several processes, and serverless functions don't keep their memory.

### Error Messages

There are several error messages that can be displayed, including:

- Incorrect username or password
- Expired reset password token
- Incorrect current password when changing password

We've got some default error messages that sound nice, but may not fit the tone of your site. You can customize these error messages in `api/src/functions/auth.js` in the `errors` prop of each of the `login`, `signup`, `forgotPassword`, `resetPassword` and `changePassword` config objects. The generated file contains tons of comments explaining when each particular error message may be shown.

### Telling Errors Apart

When `logIn()`, `signUp()`, `forgotPassword()`, `validateResetToken()`, `resetPassword()` or `changePassword()` fails, the result has an `error` and an `errorCode`. `error` is a message that you can show to the user. You can change the messages, so look at `errorCode` to handle some failures differently:

```tsx
const response = await resetPassword({ resetToken, password })

if (response.errorCode === 'reset_token_expired') {
  // Send the user back, so that they can get a new link
  toast.error('The link is too old. Ask for a new one here')
  navigate(routes.forgotPassword())
} else if (response.error) {
  toast.error(response.error)
}
```

| `errorCode`                  | Why it failed                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `invalid_credentials`        | The username or the password is wrong. For a logged in user, their current password is wrong                                                           |
| `login_rejected`             | [`login.beforeLookup()`](#loginbeforelookup), [`login.handler()`](#loginhandler) or [`login.secondFactor.verify()`](#loginsecondfactor) threw an error |
| `second_factor_required`     | The user has to [enter a code](#two-factor-login) to finish logging in                                                                                 |
| `second_factor_invalid`      | The code is wrong. The user can try again                                                                                                              |
| `second_factor_expired`      | It took too long to enter the code, or the username or the password was changed. The user has to log in again                                          |
| `field_required`             | A username or a password is missing                                                                                                                    |
| `password_rejected`          | [`signup.passwordValidation()`](#signuppasswordvalidation) threw a `PasswordValidationError`                                                           |
| `password_reused`            | The new password is the same as the old one                                                                                                            |
| `password_not_set`           | The logged in user doesn't have a password                                                                                                             |
| `reset_token_invalid`        | The reset token is missing or wrong, or it has already been used                                                                                       |
| `reset_token_expired`        | The reset token is too old                                                                                                                             |
| `email_link_invalid`         | The [email link](#email-links) is wrong, or it has already been used                                                                                   |
| `email_link_expired`         | The email link is too old                                                                                                                              |
| `too_many_email_links`       | The address already has three email links that can be used                                                                                             |
| `canceled`                   | The user closed the passkey prompt, or it timed out. Browsers don't tell which, and they can also give this error when there is no passkey to use      |
| `passkey_not_found`          | The passkey isn't in your database, for example because it has been deleted there. When a user confirms who they are, they might not have a passkey    |
| `cannot_delete_last_passkey` | The user couldn't log in without the passkey                                                                                                           |
| `confirmation_required`      | The user has to [confirm who they are](#confirming-who-the-user-is) first                                                                              |
| `not_authenticated`          | The user isn't logged in                                                                                                                               |
| `flow_not_enabled`           | You have turned this off, for example with `signup.enabled`                                                                                            |
| `untrusted_origin`           | The request came from a site that isn't one of your [`trustedOrigins`](#trustedorigins)                                                                |
| `failed`                     | Anything else                                                                                                                                          |

The errors that the functions on the [passkey client](#passkey-client-api) throw have the same values in `code`.

### Hiding Which Usernames Exist

If your users log in with their email address, a page that tells if a username exists also tells who has an account in your app.

- **Login** fails with the same message, `login.errors.invalidCredentials`, for a username that doesn't exist and for a wrong password. It also takes about as long.
- **Forgot password** gives the same answer for all usernames. See [`forgotPassword.handler()`](#forgotpasswordhandler).
- **Signup** does tell when a username is taken, because the user has to choose another one. Its `errorCode` is `failed`, like for other errors, but the message says why. With [email links](#email-links), signup gives the same answer for all addresses.

### Passkeys Config

See the [passkeys configuration](#function-config) section below.

## Environment Variables

### The Address of Your Site

Links to reset a password or to log in, passkeys and [OAuth](#oauth) need to know the address of your site. The generated function gets it from `getSiteUrl()`:

- In development it's `http://localhost:8910`, or the port that `yarn cedar dev` uses for the web side
- Netlify and Vercel provide it
- On all other hosts, set the `SITE_URL` environment variable to it, for example `SITE_URL=https://example.com`

If the address is missing in production, the function throws an error that says so. See [The Address of Your Site](../deploy/introduction.md#the-address-of-your-site) for the details, and for what happens in preview deployments.

If your `auth` function has the address written in several places, you can replace them with `getSiteUrl()` from `@cedarjs/api`.

### Cookie Domain

By default, the session cookie will not have the `Domain` property set, which a browser will default to be the [current domain only](https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies#define_where_cookies_are_sent). If your site is spread across multiple domains (for example, your site is at `example.com` but your api-side is deployed to `api.example.com`) you'll need to explicitly set a Domain so that the cookie is accessible to both.

To do this, set the `cookie.attributes.Domain` property in your `api/src/functions/auth.js` configuration, set to the root domain of your site, which will allow it to be read by all subdomains as well. For example:

```js title="api/src/functions/auth.js"
cookie: {
  attributes: {
    HttpOnly: true,
    Path: '/',
    SameSite: 'Lax',
    Secure: process.env.NODE_ENV !== 'development' ? true : false,
    // highlight-next-line
    Domain: 'example.com'
  },
  // name: 'session_%port%'
}
```

### Session Secret Key

If you need to change the secret key that's used to encrypt the session cookie, or deploy to a new target (each deploy environment should have its own unique secret key) we've got a CLI tool for creating a new one:

```
yarn cedar g secret
```

The secret has to be at least 32 characters long. Changing it logs all of your users out. To log out only some of them, see [Ending Sessions](#ending-sessions).

Note that the secret that's output is _not_ appended to your `.env` file or anything else, it's merely output to the screen. You'll need to put it in the right place after that.

:::warning[.env and Version Control]

The `.env` file is set to be ignored by git and not committed to version control. There is another file, `.env.defaults`, which is meant to be safe to commit and contain simple ENV vars that your dev team can share. The encryption key for the session cookie is NOT one of these shareable vars!

:::

## What Other Users Can See

The `User` model has what users log in with. `yarn cedar g sdl User` and `yarn cedar g scaffold User` leave out the password, the salt and other fields that dbAuth uses, and only let users with the role `ADMIN` use the queries and mutations:

```graphql title="api/src/graphql/users.sdl.js"
type Query {
  users: [User!]! @requireAuth(roles: "ADMIN")
  user(id: String!): User @requireAuth(roles: "ADMIN")
}
```

If your admins have another role, change it here. If `hashedPassword` or `salt` is required and has no default value, there is no `createUser` mutation, because it can't set them. New users [sign up](#signuphandler) instead.

The directives are for the queries and mutations, not for the `User` type. If a post has an `author` that is a `User`, everyone who can read the post can also read all fields that the `User` type has in the SDL file, like the author's email address.

### Adding a Profile Model

If your app shows users to each other, put what they may see in a model of its own, and use that in your relations. Then nothing that's public leads to the `User` model:

```graphql title="api/db/schema.prisma"
model User {
  id             String   @id @default(uuid(7))
  email          String   @unique
  hashedPassword String
  salt           String
  roles          String?
  // highlight-next-line
  profile        Profile?
}

// highlight-start
model Profile {
  id     String @id @default(uuid(7))
  name   String
  userId String @unique
  user   User   @relation(fields: [userId], references: [id])
  posts  Post[]
}
// highlight-end

model Post {
  id       Int     @id @default(autoincrement())
  title    String
  // highlight-start
  authorId String
  author   Profile @relation(fields: [authorId], references: [id])
  // highlight-end
}
```

1. Run `yarn cedar prisma migrate dev` to change your database. If your app already has users, see [Moving Existing Data](#moving-existing-data) first.

2. Ask for the name on the signup page. The generated page only has the username and password, so add a field to its form, and give the value to `signUp()`:

   ```jsx title="web/src/pages/SignupPage/SignupPage.jsx"
   const onSubmit = async (data) => {
     const response = await signUp({
       username: data.username,
       password: data.password,
       // highlight-next-line
       name: data.name,
     })
     // ...
   }

   // In the form
   <Label name="name" className="rw-label" errorClassName="rw-label rw-label-error">
     Name
   </Label>
   <TextField
     name="name"
     className="rw-input"
     errorClassName="rw-input rw-input-error"
     autoComplete="name"
     validation={{ required: { value: true, message: 'Name is required' } }}
   />
   <FieldError name="name" className="rw-field-error" />
   ```

3. Create the profile together with the user. What you give to `signUp()`, other than the username and password, is in `userAttributes`:

   ```javascript title="api/src/functions/auth.js"
   signup: {
     handler: ({ username, hashedPassword, salt, userAttributes }) => {
       return db.user.create({
         data: {
           email: username,
           hashedPassword: hashedPassword,
           salt: salt,
           // highlight-next-line
           profile: { create: { name: userAttributes.name } },
         },
       })
     }
   }
   ```

4. Add the profile to `getCurrentUser()`, so that you can show the user's name, and use the profile's `id` when they write a post:

   ```javascript title="api/src/lib/auth.js"
   return await db.user.findUnique({
     where: { id: session.id },
     select: {
       id: true,
       email: true,
       roles: true,
       // highlight-next-line
       profile: { select: { id: true, name: true } },
     },
   })
   ```

5. Run `yarn cedar g sdl Profile`. In the SDL file, remove `user` and `userId` from the type and the inputs, so that a profile doesn't lead to the user. Remove `createProfile` and `deleteProfile` too, because profiles belong to users who have signed up. Then remove the same things from the service and its test.

   If you already have SDL files for models that had a relation to `User`, change the type there too, like `author: User!` to `author: Profile!` in `posts.sdl.js`. Update the queries that use it, because a profile only has the fields you gave it. If `User` has an SDL file, remove the relations that have moved, like `posts`, from it and from the service. In a TypeScript project, `yarn cedar type-check` shows what else to change, like scenarios.

6. Everyone who is logged in can use the generated `updateProfile`. Make it change only the user's own profile:

   ```javascript title="api/src/services/profiles/profiles.js"
   export const updateProfile = ({ id, input }) => {
     return db.profile.update({
       data: { name: input.name ?? undefined },
       // highlight-next-line
       where: { id, userId: context.currentUser.id },
     })
   }
   ```

   The generated test for `updateProfile` needs a user who is logged in. Add this before the call to `updateProfile()`:

   ```javascript title="api/src/services/profiles/profiles.test.js"
   mockCurrentUser({ id: scenario.profile.one.userId })
   ```

#### Moving Existing Data

If your app has users and posts, `authorId` holds the ids of users, and has to hold the ids of profiles instead. The easiest way is to give the profiles of existing users the same id as the user. Then you don't have to change any posts:

1. Add only the `Profile` model, without `posts`, and `profile` on `User`. Leave the relation between `Post` and `User` as it is. Run `yarn cedar prisma migrate dev`.
2. Create the profiles with a [script](../cli-commands.md#generate-script), and run it with `yarn cedar exec createProfiles`:

   ```javascript title="scripts/createProfiles.js"
   import { db } from 'api/src/lib/db'

   export default async () => {
     const users = await db.user.findMany({ where: { profile: null } })

     for (const user of users) {
       await db.profile.create({
         // Use the field that has the user's name in your app
         data: { id: user.id, name: user.name, userId: user.id },
       })
     }
   }
   ```

3. Change the relation on `Post` to `Profile`, and run `yarn cedar prisma migrate dev` again.

In production, run the script after the first migration and before the second one.

#### When You Don't Need It

An app where users never see each other doesn't need a profile model. The cost is one more model, and a user without a profile is possible as far as the database is concerned.

## Ending Sessions

dbAuth keeps track of where your users are logged in, so that a login can be ended before its cookie expires. Every login is saved as a row in the `UserSession` model in your database, and the session cookie holds the id of that row. A cookie is only accepted if the row is there. When a session is ended the row is deleted, and the browser that has the cookie is no longer logged in.

These end sessions:

| What happens                                            | Which sessions end                                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| The user logs out                                       | The one in this browser, so a copy of the cookie doesn't work either                                                     |
| The user [changes their password](#changepassword)      | All others. This browser gets a new one, or none if [`changePassword.handler()`](#changepasswordhandler) returns `false` |
| The user [resets their password](#resetpasswordhandler) | All of them. This browser then gets a new one, if the user is logged in after the reset                                  |
| The user is deleted                                     | All of them                                                                                                              |
| Your code ends them                                     | The ones you choose. See [below](#listing-and-ending-sessions)                                                           |

Someone whose session has ended is not logged in, just like someone who has never logged in. They can still see your public pages, and `requireAuth()` stops them from the rest.

### How It's Set Up

`yarn cedar setup auth dbAuth` sets this up for you. This is the model:

```javascript title="api/db/schema.prisma"
model User {
  // ...
  sessions UserSession[]
}

model UserSession {
  id        String   @id
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  userAgent String?
  createdAt DateTime @default(now())
  expiresAt DateTime

  @@index([userId])
}
```

`sessions` in `api/src/lib/auth.ts` uses it:

```ts title="api/src/lib/auth.ts"
import { createSessions } from '@cedarjs/auth-dbauth-api'

import { db } from './db.js'

export const cookieName = 'session_%port%'

export const sessions = createSessions({
  db,
  cookieName,
  // The model is named `UserSession`, so it's `db.userSession`
  modelAccessor: 'userSession',
})
```

Everything that reads or creates a session needs `sessions`:

```ts title="api/src/functions/graphql.ts"
const authDecoder = createAuthDecoder(cookieName, { sessions })
```

```ts title="api/src/functions/auth.ts"
const authHandler = new DbAuthHandler(event, context, {
  // ...
  sessions,
})
```

If you use [OAuth](#oauth), also pass it to `OAuthHandler`, and if you use `@cedarjs/auth-dbauth-middleware`, to `initDbAuthMiddleware()`. If you create an auth decoder anywhere else, like in `api/src/server.ts` for [uploads](../uploads.md), pass it there too.

If you forget it somewhere, that part of your app doesn't let anyone in who shouldn't be. Code that reads a cookie for a saved session without `sessions` throws an error that tells you what to add.

### Listing and Ending Sessions

`yarn cedar g dbAuth` generates a `DevicesPage` at `/devices`, where users see where they are logged in, and log out their other devices. Link to it from wherever your app lets users manage their account. If you already have the other pages, generate only this one:

```bash
yarn cedar g dbAuth --skip-change --skip-forgot --skip-login --skip-passkeys --skip-reset --skip-signup
```

The page is only generated if `api/src/lib/auth.ts` exports `sessions`. It comes with an SDL and a service that are yours to change. The service uses `sessions`, and you can do the same in your other services:

```ts title="api/src/services/userSessions/userSessions.ts"
import { sessions } from 'src/lib/auth'

export const userSessions = async () => {
  const current = await sessions.current(context.request)
  const all = await sessions.list(context.currentUser!.id)

  return all.map((session) => ({
    ...session,
    isCurrent: session.id === current?.id,
  }))
}

export const endUserSession = ({ id }: { id: string }) => {
  return sessions.end({ id, userId: context.currentUser!.id })
}

export const endOtherUserSessions = () => {
  return sessions.endOthers(context.request)
}
```

| Function                       | Description                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions.list(userId)`        | The user's sessions that haven't expired, with the newest first. Each has an `id`, `userId`, `userAgent`, `createdAt` and `expiresAt` |
| `sessions.current(request)`    | The session the request belongs to, or `null`                                                                                         |
| `sessions.end({ id, userId })` | Ends one session. Returns `false` if this user has no session with that `id`, so a user can't end someone else's                      |
| `sessions.endOthers(request)`  | Ends all of the user's sessions except the one the request belongs to. Returns how many it ended                                      |
| `sessions.endAll(userId)`      | Ends all of the user's sessions. Returns how many it ended. Use it when you block a user, for example                                 |

`request` is `context.request` in a service. In a function, it's the event or request that the function gets.

The id of a session can't be used to log in, because the session cookie is encrypted. It's safe to send it to the user it belongs to.

To log out everyone, delete all rows: `db.userSession.deleteMany()`. Changing [`SESSION_SECRET`](#session-secret-key) also does it, and is what you should do if someone may have seen the secret.

A few things to know:

- Checking a session is one database query, by primary key, for each request from a logged in user.
- `userAgent` is what the browser said it was when the user logged in. It can be anything, so show it to the user, but don't base decisions on it.
- Rows for sessions that have expired are deleted the next time the same user logs in.
- The generators skip relations to `UserSession`, so that they don't add your users' sessions to your GraphQL API.
- If you use [multi-tenancy](../tenancy.md), `userSession` has to be in `allExcept` in `api/src/lib/db.ts`, and so do the models for [passkeys](#passkeys) and [OAuth](#oauth), if you have them. See [the tenancy docs](../tenancy.md#tenancyconfig).

### Subscriptions and Live Queries

A [subscription or live query](../realtime.md) finds out who the user is when it starts, and then stays open. To stop it from sending more to someone whose session has ended, the `@requireAuth` directive looks up the session again before each result:

```ts title="api/src/directives/requireAuth/requireAuth.ts"
import {
  AuthenticationError,
  createValidatorDirective,
} from '@cedarjs/graphql-server'

import { requireAuth as applicationRequireAuth, sessions } from 'src/lib/auth'

// ...

const validate: RequireAuthValidate = ({ directiveArgs, info }) => {
  const { roles } = directiveArgs
  applicationRequireAuth({ roles })

  // Subscriptions and live queries stay open, and this runs again for every
  // result they send. The user's session can have ended since they started
  const operation = info?.operation
  const staysOpen =
    operation?.operation === 'subscription' ||
    operation?.directives?.some(({ name }) => name.value === 'live')

  if (staysOpen) {
    return requireCurrentSession()
  }
}

async function requireCurrentSession() {
  if (!(await sessions.current(context.request))) {
    throw new AuthenticationError("You don't have permission to do that.")
  }
}
```

`yarn cedar setup auth dbAuth` adds this, unless you have changed the directive. Then you have to add it yourself.

When the session has ended, the browser gets an error with the code `UNAUTHENTICATED` instead of the next result. The connection stays open until the browser closes it.

The check is one database query for each result and field with `@requireAuth`. Other queries and mutations don't do it, because their session is looked up when the request comes in. If you have your own directives for subscriptions or live queries, add the same check to them.

### Adding It to an Existing App

An app without `sessions` has cookies that are valid until they expire. Logging out deletes the cookie from the browser, and changing the password doesn't end sessions in other browsers.

To add it:

1. Add the `UserSession` model and the `sessions` field on `User`, as [above](#how-its-set-up). If the `id` of your `User` model is an `Int`, `userId` has to be an `Int` too. If your user model has another name, use that as the type of `user`. If its id field has another name, use that in `references`.
2. Run `yarn cedar prisma migrate dev`.
3. Export `sessions` from `api/src/lib/auth.ts`, and pass it to everything that reads or creates a session, as [above](#how-its-set-up).
4. If you use subscriptions or live queries, make `@requireAuth` [check the session](#subscriptions-and-live-queries).
5. Make sure that `login.expires` is set in `api/src/functions/auth.ts`. It's in there if you haven't removed it.
6. Generate the [page where users see their devices](#listing-and-ending-sessions), if you want one.

When you deploy this, everyone has to log in again once, because their cookies don't belong to a saved session.

## Email Links

Users can log in with a link that they get by email. If they don't have an account, using the link creates one, so it's the same flow for login and signup. This is also how users who only have a passkey can log in on a new device.

1. The user enters their email address, and you send them a link.
2. The link opens a page in your app that shows which address it's for, and has a button.
3. The button logs the user in, in the browser that opened the link. New users get their account at this point, so every account has an address that belongs to the user.

You need a way to [send emails](../how-to/sending-emails.md), and `authFields.username` has to be the user's email address.

### Setting It Up

When you set up dbAuth, answer yes to the question about email links, or use `--email-links`:

```bash
yarn cedar setup auth dbAuth --email-links
```

This sets up everything that's described here, except for sending the email. Run `yarn cedar prisma migrate dev` afterwards, and `yarn cedar g dbAuth` if you didn't let the command generate the pages. During development, `handler()` prints the links in the terminal. In production it throws an error until you have changed it.

To add email links to an app that already uses dbAuth, add a model for the links, and run `yarn cedar prisma migrate dev`:

```graphql title="api/db/schema.prisma"
model EmailLink {
  tokenHash String   @id
  email     String
  expiresAt DateTime

  @@index([email])
  @@index([expiresAt])
}
```

Then turn on email links in your `auth` function:

```ts title="api/src/functions/auth.ts"
import { getSiteUrl } from '@cedarjs/api'

const emailLinkOptions: DbAuthHandlerOptions['emailLink'] = {
  handler: async ({ email, token }) => {
    if (token) {
      await sendLoginEmail(email, `${getSiteUrl()}/email-link?token=${token}`)
    } else {
      await sendNoAccountEmail(email)
    }
  },
  // How long a link can be used, in seconds
  expires: 60 * 15,
}

const authHandler = new DbAuthHandler(event, context, {
  emailLink: emailLinkOptions,
  // The model is named `EmailLink`, so it's `db.emailLink`
  emailLinkModelAccessor: 'emailLink',
  // ...
})
```

- `handler()` is called for every address, also those that don't have an account. `token` is only `undefined` if the address doesn't have an account and [`signup.enabled`](#signupenabled) is `false`.
- `email` is the address that the account has. For a new user it's the address they typed, in lower case. If they type `Ada@example.com` the next time, they still get a link for the same account.
- If `handler()` throws an error, `sendEmailLink()` returns the message, so that the user knows that the email wasn't sent. Don't throw an error because `token` is `undefined`. That would tell the visitor that the address doesn't have an account. Send an email that says so instead.
- An address can have three links that haven't been used or expired. After that `sendEmailLink()` fails with `too_many_email_links`, and the links that the user already has keep working. To also limit how many emails each visitor can make you send, add a `beforeSend({ email })` option. It works like [`beforeLookup()`](#limiting-attempts) does for the other methods. `login.beforeLookup()` isn't called when someone uses a link.

### The Pages

`yarn cedar g dbAuth` sees that your `auth` function has the `emailLink` option, and generates pages that use it:

- The login page has a button that sends a login link. The rest of the page is the same as without email links.
- The signup page only asks for the email address.
- `EmailLinkPage`, at `/email-link`, is where the links go. New users choose a password there. If you use passkeys they can create one instead, and users who log in with a link are asked if they want to add one.
- On the passkeys page, users can confirm who they are with a login link. This needs `email` in what `getCurrentUser()` returns. `yarn cedar setup auth dbAuth --email-links` adds it.

If you already have the pages, add `--force` to replace them. This overwrites the changes you've made to them.

To build the pages yourself, start with the one where users ask for a link. It calls `sendEmailLink()`, which gives the same answer whether or not there is an account:

```tsx title="web/src/pages/LoginPage/LoginPage.tsx"
import { sendEmailLink } from '@cedarjs/auth-dbauth-web/emailLink'

const onSubmit = async ({ email }: { email: string }) => {
  const { error } = await sendEmailLink(email)

  if (error) {
    toast.error(error)
  } else {
    toast.success(`We have sent a link to ${email}`)
  }
}
```

The page that the link goes to calls `validateEmailLink()` to find out who the link is for, and then `logIn()` when the user clicks the button. This page is for a route with the path `/email-link`:

```tsx title="web/src/pages/EmailLinkPage/EmailLinkPage.tsx"
import { useEffect, useState } from 'react'

import { validateEmailLink } from '@cedarjs/auth-dbauth-web/emailLink'
import type { ValidateEmailLinkResponse } from '@cedarjs/auth-dbauth-web/emailLink'
import { navigate, routes } from '@cedarjs/router'

import { useAuth } from 'src/auth'

const EmailLinkPage = ({ token }: { token: string }) => {
  const { logIn } = useAuth()
  const [link, setLink] = useState<ValidateEmailLinkResponse>()
  const [message, setMessage] = useState<string>()

  useEffect(() => {
    validateEmailLink(token).then(setLink)
  }, [token])

  const onClick = async () => {
    const response = await logIn({ emailLinkToken: token })

    if (response.error || response.message) {
      // It's a message if `signup.handler()` returned one instead of a user
      setMessage(response.error || response.message)
    } else {
      navigate(routes.home())
    }
  }

  if (!link) {
    return null
  }

  if (link.error || message) {
    return <p>{link.error || message}</p>
  }

  return (
    <button onClick={onClick}>
      {link.isNewUser ? 'Sign up' : 'Log in'} as {link.email}
    </button>
  )
}

export default EmailLinkPage
```

:::warning

Don't log the user in when the page opens. Email scanners open links to check them, and that would use up the link. Always show the address too. Otherwise someone could send a link to their own account to another person, who might not notice whose account they're in.

:::

If your auth function has another URL, pass the same `dbAuthUrl` as you do to `createDbAuthClient()`, like `sendEmailLink(email, { dbAuthUrl })`.

### New Users

[`signup.handler()`](#signuphandler) creates the user, with the address in `username`. It gets `emailConfirmed: true`, which it doesn't for other signups. `hashedPassword` is an empty string, unless you let new users choose a password on the page and pass it to `logIn()`. You can pass other fields too, and they end up in `userAttributes`:

```tsx
await logIn({ emailLinkToken: token, password, name })
```

A password that [`signup.passwordValidation()`](#signuppasswordvalidation) doesn't accept doesn't use up the link, so the user can try another one. The same goes for errors that `signup.handler()` throws. Keep the form on the page when `logIn()` returns an error, like the generated page does. These fields are ignored for users who already have an account.

Using a link counts as [confirming who you are](#confirming-who-the-user-is). If you use [passkeys](#passkeys), the page can offer to add one right after `logIn()`, by calling `client.register()`.

#### signup.allowUnconfirmedEmail

When email links are on, users can't sign up in any other way with `signUp()`, with or without a passkey. It would let people create accounts with addresses that aren't theirs, and tell visitors which addresses are taken. If you want that anyway, set `signup.allowUnconfirmedEmail` to `true`. [OAuth](#oauth) signups always work.

### Backup Addresses

Links only work for the address that users have as their username. Add `findUser()` to also let them log in with a link to another address, like a backup address that they can use if they lose access to the first one:

```ts title="api/src/functions/auth.ts"
const emailLinkOptions: DbAuthHandlerOptions['emailLink'] = {
  findUser: async ({ email }) => {
    const user = await db.user.findUnique({ where: { backupEmail: email } })

    return user?.backupEmail ? { user, email: user.backupEmail } : null
  },
  // ...
}
```

`findUser()` is called with an address that no user has as their username. `email` is in lower case, so save the addresses in lower case too. Return the user from the database, together with the address as it's saved. dbAuth checks that it's the same address, because some databases also find ones that only look the same.

**Only return addresses that the user has shown are theirs.** Whoever gets the email can log in. This example saves the address when the user has opened a link that was sent to it. It uses a [signed token](../signed-tokens.md), so there's nothing to save until then:

```graphql title="api/db/schema.prisma"
model User {
  // ...
  backupEmail String? @unique
}
```

```ts title="api/src/graphql/backupEmail.sdl.ts"
export const schema = gql`
  type Mutation {
    addBackupEmail(email: String!): Boolean! @requireAuth
    confirmBackupEmail(token: String!): Boolean! @requireAuth
  }
`
```

```ts title="api/src/services/backupEmail/backupEmail.ts"
import { createSignedToken, verifySignedToken } from '@cedarjs/api'
import { isIdentityConfirmed } from '@cedarjs/auth-dbauth-api'
import { context } from '@cedarjs/context'
import { ForbiddenError } from '@cedarjs/graphql-server'

import { cookieName } from 'src/lib/auth'
import { db } from 'src/lib/db'
import { sendBackupEmailLink } from 'src/lib/email'

const purpose = 'backup-email'

interface BackupEmail {
  // Use the same type as `User.id` has in your schema
  userId: string
  email: string
}

export const addBackupEmail = async ({ email }: { email: string }) => {
  if (!isIdentityConfirmed(context.request, cookieName)) {
    throw new ForbiddenError('Confirm who you are and try again')
  }

  const payload = {
    userId: context.currentUser?.id,
    email: email.toLowerCase(),
  }
  const token = createSignedToken({ payload, purpose, expiresIn: '1h' })
  await sendBackupEmailLink(payload.email, token)

  return true
}

export const confirmBackupEmail = async ({ token }: { token: string }) => {
  const { userId, email } = verifySignedToken<BackupEmail>(token, { purpose })

  // Someone else can have added the address of the user who opens the link
  if (userId !== context.currentUser?.id) {
    throw new ForbiddenError('Log in as the user who added the address')
  }

  await db.user.update({ where: { id: userId }, data: { backupEmail: email } })

  return true
}
```

Call `client.confirmIdentity()` before `addBackupEmail`, and `confirmBackupEmail` from the page that the link goes to. See [Your Own Sensitive Operations](#your-own-sensitive-operations).

`login.handler()` gets `emailConfirmed: false` for a login with a backup address, because the link says nothing about the address that the user has as their username.

### Adding It to an Existing App

Your users can have signed up with capital letters in their address, like `Ada@example.com`. If your database is case-sensitive, a user who types `ada@example.com` isn't found, and gets a new account. With PostgreSQL and MongoDB, set [`usernameMatch`](#usernamematch) to `'insensitive'` for both login and signup. With SQLite, change the addresses to lower case before you turn on email links. Users who log in with a password then have to type the address in lower case too.

If your app hasn't checked who owns the addresses, someone can have created an account with an address that isn't theirs. When the real owner logs in with a link, the person who created the account can still log in with their password or passkey.

dbAuth can't tell which accounts that is, but you can. [`login.handler()`](#loginhandler) gets `emailConfirmed: true` in its second argument when the user logs in with a link. If you save when an address was confirmed, you can remove everything else that gives access to the account the first time:

```ts title="api/src/functions/auth.ts"
const loginOptions: DbAuthHandlerOptions['login'] = {
  handler: async (user, { emailConfirmed }) => {
    if (emailConfirmed && !user.emailConfirmedAt) {
      const where = { userId: user.id }

      await db.$transaction([
        db.userCredential.deleteMany({ where }),
        db.oAuth.deleteMany({ where }),
        db.userSession.deleteMany({ where }),
        db.user.update({
          where: { id: user.id },
          data: { hashedPassword: '', emailConfirmedAt: new Date() },
        }),
      ])
    }

    return user
  },
  // ...
}
```

Leave out the models you don't have. If your app doesn't [save sessions](#ending-sessions), nothing ends the logins that already exist, so the other person can stay logged in until their cookie expires. Set `emailConfirmedAt` in `signup.handler()` too, if `emailConfirmed` is `true` there.

This also removes the password and the passkeys of users who did own their address, but never confirmed it. Ask your users to confirm their address before you turn on email links, so that it happens to as few of them as possible.

<a id="webauthn"></a>

## Passkeys

Passkeys are built on [WebAuthn](https://webauthn.guide/), a specification written by the W3C and FIDO with participation from Google, Mozilla, Microsoft, and others. It defines a standard way to use public key cryptography instead of a password to authenticate users.

That's a very technical way of saying: users can log in with [TouchID](https://en.wikipedia.org/wiki/Touch_ID), [FaceID](https://en.wikipedia.org/wiki/Face_ID), [Windows Hello](https://support.microsoft.com/en-us/windows/learn-about-windows-hello-and-set-it-up-dae28983-8242-bb2a-d3d1-87c9d265a5f0), [Yubikey](https://www.yubico.com/), and more.

<img
  width="401"
  alt="image"
  src="https://user-images.githubusercontent.com/300/174893269-2cbb1008-ab84-4121-80ee-cfa9250ba1bd.png"
/>

We'll refer to whatever biometric device that's used as simply a "device" below. The WebAuthn flow includes two "phases":

1. **Registration**: the first time a new device is added for a user (a user can have multiple devices registered)
2. **Authentication**: the device is recognized and can be used to login on subsequent visits

### User Experience

The `LoginPage` that Cedar generates lets users log in with a passkey in two ways. Both work next to the regular username/password form:

- When they click on the username field, the browser offers their passkeys together with their saved passwords. See [Passkeys in the Browser's Autofill](#passkeys-in-the-browsers-autofill)
- They can click the "Sign in with a passkey" button. See [Signing In with a Passkey](#signing-in-with-a-passkey)

Either way, they are then shown the browser's prompt to scan their fingerprint/face:

<img
  width="362"
  alt="The browser's prompt to scan a fingerprint"
  src="https://user-images.githubusercontent.com/300/174903492-deae26db-232e-4712-a81b-4b703be12a4b.png"
/>

Users need a passkey before they can log in with one, and there are two ways to get it:

- New users can create their account with a passkey on the generated `SignupPage`. See [Signing Up with a Passkey](#signing-up-with-a-passkey)
- Users who are logged in can add one on the generated `PasskeysPage`. See [Managing Passkeys](#managing-passkeys)

### How it Works

The back and forth between the web and api sides works like this:

**Registration**

1. When the user adds a passkey, a request is made to the server for "registration options" which is a JSON object containing details about the server and user (domain, username).
2. Your app receives that data and then makes a browser API call that says to start the biometric reader with the received options
3. The user scans their fingerprint/face and the browser API returns an ID representing this device, a public key and a few other fields for validation on the server
4. The ID, public key, and additional details are sent to the server to be verified. Assuming the are, the device is saved to the database in a `UserCredential` table (you can change the name if you want).

A similar process takes place when authenticating:

**Authentication**

1. The web side asks the server for "authentication options"
2. The server responds with the options, which include a random challenge. The server doesn't know who the user is at this point. It also sets a short-lived, encrypted cookie with the challenge
3. The web side receives the options from the server and a browser API call is made. The browser lets the user pick one of the passkeys they have for your site, and prompts them to scan their fingerprint/face
4. The ID, user details and a signature are sent to the server. The server finds the user from the ID, and checks that the signature is for the challenge in the cookie and was made with the device's private key. If so, the regular login cookie is set (the same as if the user had used username/password login)

This also works in a browser where the user has never logged in before. See [Signing In with a Passkey](#signing-in-with-a-passkey).

In both cases, actual scanning and matching of devices is handled by the operating system: all we care about is that we are given a credential ID and a public key back from the device.

### Browser Support

WebAuthn is supported in the following browsers (as of July 2022):

| OS      | Browser | Authenticator                                                  |
| ------- | ------- | -------------------------------------------------------------- |
| macOS   | Firefox | Yubikey Security Key NFC (USB), Yubikey 5Ci, SoloKey           |
| macOS   | Chrome  | Touch ID, Yubikey Security Key NFC (USB), Yubikey 5Ci, SoloKey |
| iOS     | All     | Face ID, Touch ID, Yubikey Security Key NFC (NFC), Yubikey 5Ci |
| Android | Chrome  | Fingerprint Scanner, caBLE                                     |
| Android | Firefox | Screen PIN                                                     |

### Configuration

Passkeys require a few updates to your codebase:

1. Adding a `UserCredential` model
2. Adding configuration options in `api/src/functions/auth.js`
3. Adding a `PasskeyClient` in `web/src/auth.ts`
4. Letting users log in with a passkey on the login page, and add one when they're logged in

:::info
If you setup dbAuth and generated the pages with passkeys then all of these steps have already been done for you! As described in the post-setup instructions you just need to add the required fields to your `User` model, create a `UserCredential` model, and you're ready to go!

If you didn't set up passkeys at first, but decided you now want them, you could run the setup and generator commands again with the `--force` flag to overwrite your existing files. Any changes you made will be overwritten, but if you do a quick diff in git you should be able to port over most of your changes.
:::

### Schema Updates

You'll need to add three fields to your `User` model, and a new `UserCredential` model to store the devices that are used and associate them with a user:

```javascript title="api/db/schema.prisma"
datasource db {
  provider = "sqlite"
}

generator client {
  provider               = "prisma-client"
  output                 = "./generated/prisma"
  moduleFormat           = "cjs"
  generatedFileExtension = "mts"
  importFileExtension    = "mts"
}

model User {
  id                  String  @id @default(uuid(7))
  email               String  @unique
  hashedPassword      String
  salt                String
  resetToken          String?
  resetTokenExpiresAt DateTime?
  // highlight-start
  passkeyChallenge    String? @unique
  passkeyUserHandle   String?
  credentials         UserCredential[]
  // highlight-end
}

// highlight-start
model UserCredential {
  id         String @id
  userId     String
  user       User   @relation(fields: [userId], references: [id])
  publicKey  Bytes
  transports String?
  counter    BigInt
  aaguid     String?
  name       String?
  createdAt  DateTime @default(now())
}
// highlight-end
```

If the `id` of your `User` model is an `Int`, `userId` has to be an `Int` too.

Run `yarn cedar prisma migrate dev` to apply the changes to your database.

:::warning[Do Not Allow GraphQL Access to `UserCredential`]

As you can probably tell by the name, this new model contains secret credential info for the user. You **should not** make this data publicly available by adding an SDL file to `api/src/graphql`.

The generators skip relations to `UserCredential`, so that generating the SDL for your `User` model doesn't add your users' passkeys to your GraphQL API. If you've given the model another name, remove the `credentials` field from the `User` SDL yourself.

:::

### Function Config

Next we need to let dbAuth know about the new field and model names, as well as how you want passkeys to behave (see the highlighted section)

```javascript title="api/src/functions/auth.js"
import { db } from 'src/lib/db'
import { getSiteUrl } from '@cedarjs/api'
import { DbAuthHandler } from '@cedarjs/auth-dbauth-api'

export const handler = async (event, context) => {
  // assorted handler config here...

  const authHandler = new DbAuthHandler(event, context, {
    db: db,
    authModelAccessor: 'user',
    // highlight-start
    credentialModelAccessor: 'userCredential',
    // highlight-end
    authFields: {
      id: 'id',
      username: 'email',
      hashedPassword: 'hashedPassword',
      salt: 'salt',
      resetToken: 'resetToken',
      resetTokenExpiresAt: 'resetTokenExpiresAt',
      // highlight-start
      challenge: 'passkeyChallenge',
      userHandle: 'passkeyUserHandle',
      // highlight-end
    },

    cookie: {
      attributes: {
        HttpOnly: true,
        Path: '/',
        SameSite: 'Lax',
        Secure: process.env.NODE_ENV !== 'development' ? true : false,
      },
    },

    forgotPassword: forgotPasswordOptions,
    login: loginOptions,
    resetPassword: resetPasswordOptions,
    signup: signupOptions,

    // highlight-start
    passkeys: {
      enabled: true,
      name: 'Passkey Test',
      domain: new URL(getSiteUrl()).hostname,
      origin: getSiteUrl(),
      type: 'platform',
      timeout: 60000,
      credentialFields: {
        id: 'id',
        userId: 'userId',
        publicKey: 'publicKey',
        transports: 'transports',
        counter: 'counter',
        aaguid: 'aaguid',
        name: 'name',
      },
      allowedCredentialFields: ['createdAt', 'aaguid'],
    },
    // highlight-end
  })

  return await authHandler.invoke()
}
```

- `credentialModelAccessor` specifies the name of the accessor that you call to access the model you created to store credentials. If your model name is `UserCredential` then this field would be `userCredential` as that's how Prisma's naming conventions work.
- `authFields.challenge` specifies the name of the field in the user model that will hold the WebAuthn challenge string while a user registers a device. This string is generated automatically whenever a registration starts and is one more verification that the browser request came from this user. A user can only have one registration going at a time. The most recent one will clobber any previous one that's in progress. Logins don't use this field. They keep the challenge in an [encrypted cookie](#signing-in-with-a-passkey).
- `authFields.userHandle` specifies the name of an optional field in the user model that holds what a user's passkeys identify them with. It's only saved for users who [sign up with a passkey](#signing-up-with-a-passkey), which isn't possible without this field. Other users' passkeys identify them with their id.
- `passkeys.enabled` is a boolean, denoting whether the server should respond to passkey requests. If you decide to stop using passkeys, you'll want to turn it off here as well as remove passkeys from your LoginPage and SignupPage.
- `passkeys.name` is the name of the app that will show in some browser's prompts to use the device
- `passkeys.domain` is the domain that passkeys are created for, without protocol and port, like `app.example.com`, or `localhost` in development. Passkeys stop working if you change it. With the parent domain, like `example.com`, they work on all of its subdomains, but `origin` still has to be the exact address of your site
- `passkeys.origin` is the address of your site, _including_ the protocol and port, like `https://app.example.com`, or `http://localhost:8910` in development. Both options use [`getSiteUrl()`](#the-address-of-your-site) in the generated function
- `passkeys.type`: the type of device that's allowed to be used (see [next section below](#passkey-type-option))
- `passkeys.timeout`: how long to wait for a device to be used in milliseconds (defaults to 60 seconds). It's also how long the server accepts a [login](#signing-in-with-a-passkey) after it has started. Logins that use the browser's [autofill](#passkeys-in-the-browsers-autofill) get at least 10 minutes
- `passkeys.allowedCredentialFields`: an optional list of extra fields in your credential model that users get when they [list their passkeys](#managing-passkeys)
- `passkeys.hasOtherLoginMethod`: an optional function that tells if a user can log in without a password or a passkey. See [Managing Passkeys](#managing-passkeys)
- `passkeys.credentialFields`: lists the expected field names that dbAuth uses internally mapped to what they're actually called in your model. `id`, `userId`, `publicKey`, `transports` and `counter` are required. `aaguid` is optional, and lets you [show which password manager a passkey is in](#showing-which-password-manager-a-passkey-is-in). `name` is optional too, and lets users [name their passkeys](#letting-users-name-their-passkeys).

### Passkey `type` Option

The config option `passkeys.type` tells the browser what kind of device to ask for when a user creates a passkey. It can be set to `any`, `platform` or `cross-platform`:

- `platform` means to ask for embedded devices (TouchID, FaceID, Windows Hello)
- `cross-platform` means to ask for other devices (like a phone, or a Yubikey USB fingerprint reader)
- `any` means to ask for both platform and cross-platform devices

It's not a restriction, because dbAuth doesn't check what kind of device a passkey was created on. With `platform`, users can still [add a passkey on another device](#managing-passkeys).

Whatever the type is, dbAuth only registers [discoverable credentials](https://web.dev/articles/webauthn-discoverable-credentials), also known as passkeys. TouchID, FaceID, Windows Hello and password managers support them. Some security keys don't, or have no room for more of them, and then registering fails.

In some browsers this can lead to a pretty drastic UX difference. For example, here is the interface in Chrome on macOS with the included TouchID sensor on a Macbook Pro:

#### **any**

<img
  width="446"
  alt="image"
  src="https://user-images.githubusercontent.com/300/174896660-c2960921-046c-49ad-8ff0-38c019569371.png"
/>

If you pick "Add a new Android Phone" you're presented with a QR code:

<img
  width="445"
  alt="image"
  src="https://user-images.githubusercontent.com/300/174896265-bb513c82-56a7-4bbc-892e-97aa8a57f525.png"
/>

If you pick "USB Security Key" you're given the chance to scan your fingerprint in a 3rd party USB device:

<img
  width="445"
  alt="image"
  src="https://user-images.githubusercontent.com/300/174896250-a0c447e7-c238-47bb-ab14-86b63385178e.png"
/>

And finally if you pick "This device" you're presented with the standard interface you'd get if used `platform` as your type:

<img
  width="251"
  alt="image"
  src="https://user-images.githubusercontent.com/300/174895503-de913272-f219-4d28-9e86-ac6190785dfd.png"
/>

You'll have to decide if this UX tradeoff is worth it for your customers, as it can be pretty confusing when first presented with all of these options when someone is just used to using TouchID or FaceID.

#### **platform**

The `platform` option provides the simplest UI and one that users with a TouchID or FaceID will be immediately familiar with:

<img
  width="251"
  alt="image"
  src="https://user-images.githubusercontent.com/300/174895503-de913272-f219-4d28-9e86-ac6190785dfd.png"
/>

Note that you can also fallback to use your user account password (on the computer itself) in addition to TouchID:

<img
  width="251"
  alt="image"
  src="https://user-images.githubusercontent.com/300/174895743-24042578-4461-4c3b-b51c-8abc0325f065.png"
/>

Both the password and TouchID scan will count as the same device, so users can alternate between them if they want.

#### **cross-platform**

This interface is the same as `any`, but without the option to pick "This device":

<img
  width="445"
  src="https://user-images.githubusercontent.com/300/174896275-066b163b-8203-4287-9e3f-ba545552dd22.png"
/>

So while the `any` option is the most flexible, it's also the most confusing to users. If you do plan on allowing any device, you may want to do a user-agent check and try to explain to users what the different options actually mean.

The api-side is now ready to go.

### Web Side Updates

If you generated your login/signup pages with `yarn cedar g dbAuth --passkeys` then all of these changes are in place and you can start using passkeys right away! Otherwise, read on.

First you'll need to import the `PasskeyClient` and give it to `createDbAuthClient()`:

```ts title="web/src/auth.ts"
import { createDbAuthClient, createAuth } from '@cedarjs/auth-dbauth-web'
// highlight-start
import PasskeyClient from '@cedarjs/auth-dbauth-web/passkeys'

const dbAuthClient = createDbAuthClient({ passkeys: new PasskeyClient() })
// highlight-end

export const { AuthProvider, useAuth } = createAuth(dbAuthClient)
```

Now you're ready to access the functionality added by the passkey client. The easiest way to do this would be to generate a new `LoginPage` with `yarn cedar g dbAuth --passkeys`, even if it's in a brand new, throwaway app, and copy the pieces you need (or just replace your existing login page with it).

The gist of building a login flow is that you let users log in with a passkey next to the username/password form, with a [button](#signing-in-with-a-passkey) and with the [browser's autofill](#passkeys-in-the-browsers-autofill). This is all handled in the LoginPage template that Cedar generates for you. Users who are logged in can [add a passkey](#managing-passkeys) on the PasskeysPage.

### Passkey Client API

The `PasskeyClient` that we gave to `createDbAuthClient()` can be destructured from `useAuth()`:

```javascript
const { isAuthenticated, client, logIn } = useAuth()
```

`client` gives you access to eight functions for working with passkeys:

- `client.isSupported()`: returns a Promise which resolves to a boolean—whether or not passkeys are supported in the current browser
- `client.register()`: returns a Promise which gets options from the server, presents the prompt to scan your fingerprint/face, and then sends the result up to the server. It will either resolve successfully with an object `{ verified: true }` or throw an error. The user has to be logged in. Use it to let them add their first passkey, or [another one](#managing-passkeys) The user has to [confirm who they are](#confirming-who-the-user-is) first
- `client.authenticate()`: returns a Promise which gets options from the server, presents the prompt to scan the user's fingerprint/face, and then sends the result up to the server. It will either resolve successfully with `true` or throw an error. The user can pick any passkey they have for your site. See the next section
- `client.signUp({ username, ...userAttributes })`: returns a Promise which presents the prompt to create a passkey, and then creates a user that logs in with it. It will either resolve with the response from the server or throw an error. See [Signing Up with a Passkey](#signing-up-with-a-passkey)
- `client.authenticateWithAutofill({ signal })`: like `client.authenticate()`, but the user picks the passkey in the browser's autofill. See [Passkeys in the Browser's Autofill](#passkeys-in-the-browsers-autofill)
- `client.getPasskeys()`: returns a Promise which resolves to a list of the logged in user's passkeys. See [Managing Passkeys](#managing-passkeys)
- `client.renamePasskey(id, name)`: returns a Promise which saves the logged in user's own name for one of their passkeys. It will either resolve with `true` or throw an error. See [Letting Users Name Their Passkeys](#letting-users-name-their-passkeys)
- `client.deletePasskey(id)`: returns a Promise which deletes one of the logged in user's passkeys. It will either resolve with `true` or throw an error. See [Managing Passkeys](#managing-passkeys). The user has to [confirm who they are](#confirming-who-the-user-is) first
- `client.confirmIdentity()`: returns a Promise which presents the prompt to scan the logged in user's fingerprint/face. With `client.confirmIdentity({ password })` it checks their password instead. It will either resolve with `true` or throw an error. See [Confirming Who the User Is](#confirming-who-the-user-is)

### Signing In with a Passkey

`client.authenticate()` doesn't need to know who the user is. The browser shows the passkeys the user has for your site, and the one they pick decides who they are logged in as. This works in a browser where they have never logged in before, for example when their passkey is synced through iCloud Keychain, Google Password Manager or 1Password.

The login page that `yarn cedar g dbAuth --passkeys` generates has a "Sign in with a passkey" button. To add one to your own login page, call `logIn()` with `passkey: true`. It calls `client.authenticate()` for you and updates `useAuth()`. If the login fails, or the user cancels it, the result has an `error`:

```tsx title="web/src/components/PasskeyButton/PasskeyButton.tsx"
import { toast } from '@cedarjs/web/toast'

import { useAuth } from 'src/auth'

const PasskeyButton = () => {
  const { logIn } = useAuth()

  const onClick = async () => {
    const response = await logIn({ passkey: true })

    if (response.error) {
      toast.error(response.error)
    }
  }

  return (
    <button type="button" onClick={onClick}>
      Sign in with a passkey
    </button>
  )
}

export default PasskeyButton
```

`error` is a message you can show to the user, and `errorCode` [tells the failures apart](#telling-errors-apart). For example, use `if (response.error && response.errorCode !== 'canceled')` to not show an error to users who changed their mind. The generated page does this. If you call `client.authenticate()` yourself, the error it throws has the same value in `code`.

A few things to know:

- Users have to have a passkey first. They get one when they [sign up with a passkey](#signing-up-with-a-passkey), or with `client.register()` while they are logged in. See [Managing Passkeys](#managing-passkeys).
- A credential that isn't discoverable can't be used, because the browser can't find it. That can be the case for security keys registered with Cedar v7 or earlier. Users with such a key have to log in some other way and register it again with `client.register()`.
- [`login.handler()`](#loginhandler) is called before the user is logged in, like when they log in with a password. If it throws, `logIn({ passkey: true })` returns the message in `error`, and `client.authenticate()` throws.
- The challenge that the passkey signs is stored in an encrypted, `HttpOnly` cookie named `passkey-login-challenge`. It has the attributes you configure in [`cookie`](#cookie-config), and it's valid for `passkeys.timeout`, or at least 10 minutes for a login that uses the browser's autofill. A browser has one such cookie, so the login that was started last is the one that works. If the user has the login page open in two tabs, the first try in the older tab can fail. The generated login page then starts over, so trying again works.

### Passkeys in the Browser's Autofill

Browsers can offer the user's passkeys together with their saved passwords when they click on the username field. The user doesn't have to know if they have a passkey for your site: if they do, it's in the list. The login page that `yarn cedar g dbAuth --passkeys` generates does this.

To add it to your own login page:

1. Set `autoComplete="username webauthn"` on the username field. `webauthn` has to be last.
2. Call `logIn()` with `passkey: 'autofill'` when the field is on the page.

```tsx title="web/src/pages/LoginPage/LoginPage.tsx"
const { isAuthenticated, loading, logIn } = useAuth()
const [passkeyFailures, setPasskeyFailures] = useState(0)

useEffect(() => {
  if (loading || isAuthenticated) {
    return
  }

  const controller = new AbortController()

  logIn({ passkey: 'autofill', signal: controller.signal }).then(
    (response) => {
      if (response.error) {
        if (response.errorCode !== 'canceled') {
          toast.error(response.error)
        }

        // Offer the passkeys again
        setPasskeyFailures((failures) => failures + 1)
      }
    },
    () => {
      // The browser doesn't support this, or it was stopped
    }
  )

  return () => controller.abort()
}, [loading, isAuthenticated, logIn, passkeyFailures])
```

Nothing is shown until the user clicks on the field, so the promise is pending until they pick a passkey. When they do, it resolves with the same result as `logIn({ passkey: true })`.

It rejects if the user can't pick a passkey, and you can usually ignore that. It happens when:

- the browser doesn't support passkeys in autofill
- `signal` is aborted
- another passkey prompt is opened, by `logIn({ passkey: true })` or `client.register()`. If your page also has a passkey button, call `logIn({ passkey: 'autofill' })` again when the login with the button has failed
- the user closes the fingerprint/face prompt, in some browsers

### Signing Up with a Passkey

Users can sign up with a passkey and never choose a password. The signup page that `yarn cedar g dbAuth --passkeys` generates has a "Sign up with a passkey" button for this. To add one to your own signup page, call `signUp()` with `passkey: true` and no password:

```tsx
const { signUp } = useAuth()

const onPasskeySignUp = async (username: string) => {
  const response = await signUp({ username, passkey: true })

  if (response.message) {
    // The user was created, but not logged in
    toast(response.message)
  } else if (response.error) {
    toast.error(response.error)
  }
}
```

Anything else you pass to `signUp()` ends up in `userAttributes`, like it does for a signup with a password.

It needs the field that [`authFields.userHandle`](#function-config) is the name of. If your app doesn't have it, add it to your `User` model, run `yarn cedar prisma migrate dev` and add the name to `authFields`:

```prisma title="api/db/schema.prisma"
model User {
  // ...
  passkeyUserHandle  String?
}
```

```ts title="api/src/functions/auth.ts"
authFields: {
  // ...
  userHandle: 'passkeyUserHandle',
},
```

Then save `passkey` in [`signup.handler()`](#signuphandler). It's `undefined` for users who sign up with a password. Prisma leaves out fields that are `undefined`, so the same code works for both:

```ts title="api/src/functions/auth.ts"
handler: ({ username, hashedPassword, salt, passkey }) => {
  return db.user.create({
    data: {
      email: username,
      hashedPassword,
      salt,
      // highlight-start
      passkeyUserHandle: passkey?.userHandle,
      credentials: { create: passkey?.credential },
      // highlight-end
    },
  })
},
```

Create the user and the credential in the same call, like above. Then the database saves both or neither, so if something goes wrong the user can try again with the same username.

`passkey.credential` has the fields `id`, `publicKey`, `transports` and `counter`, and `aaguid` if you [save it](#showing-which-password-manager-a-passkey-is-in). If they have other names in your `UserCredential` model, map them:

```ts
credentials: {
  create: passkey && {
    credentialId: passkey.credential.id,
    // ...
  },
},
```

The browser creates the passkey first. The user is only created when the server has verified it, so a visitor who cancels the prompt can try again, or sign up with a password, with the same username. When the signup fails, the result has an `error` that you can show to the user, and an [`errorCode`](#telling-errors-apart). It's `canceled` if the user closed the prompt, and `failed` if, for example, the username is taken or `signup.handler()` threw.

A few things to know:

- If `signup.handler()` creates a user without saving the passkey, `signUp()` returns an error that says so. The user is still in your database, but can't log in, so try it out before you let users sign up this way.
- `signup.handler()` gets an empty string as `hashedPassword`. No password matches it, so the user can only log in with their passkey. `signup.passwordValidation()` isn't called.
- Save the `salt` even though there is no password. It's needed if the user sets a password later, and if your handler returns a message instead of the user, it's how dbAuth finds the user to check that the passkey was saved.
- Users can set a password with the [forgot password](#forgotpasswordhandler) flow. That is also how they get back in if they lose their passkey, so keep it enabled, or give them some other way to recover their account.
- If the signup fails after the prompt, for example because `signup.handler()` throws, the user has a passkey in their password manager that doesn't work. Check what you can in the page, before you call `signUp()`. dbAuth checks that the username is free before it opens the prompt.
- The challenge that the browser gets is stored in an encrypted, `HttpOnly` cookie named `passkey-signup-challenge`. It has the attributes you configure in [`cookie`](#cookie-config), and it's valid for `passkeys.timeout`.

### Managing Passkeys

Logged in users can list, add and delete their passkeys. `yarn cedar g dbAuth --passkeys` generates a `PasskeysPage` for this, at `/passkeys`. Link to it from wherever your app lets users manage their account. It's the only one of the generated pages where users who already have an account can get a passkey.

To get only that page, for example in an app that already has the others, run:

```bash
yarn cedar g dbAuth --passkeys --skip-change --skip-devices --skip-forgot --skip-login --skip-reset --skip-signup
```

The page sends users who aren't logged in to the login page. When a user adds or deletes a passkey, it asks them to [confirm who they are](#confirming-who-the-user-is) with a passkey or their password. In apps that use dbAuth's [OAuth](#oauth), they can also confirm with their provider. Delete the buttons for providers you don't use.

To build your own page, use these functions:

```tsx
const { client } = useAuth()

// The logged in user's passkeys
const passkeys = await client?.getPasskeys()

// Lets the user add one. They confirm who they are with their password here
await client?.confirmIdentity({ password })
await client?.register()

// Lets the user add one on another device, for example their phone
await client?.confirmIdentity({ password })
await client?.register({ device: 'other' })

// Deletes one. The user confirms with one of their passkeys here
await client?.confirmIdentity()
await client?.deletePasskey(id)
```

Password managers only sync passkeys between devices that they're on. A passkey that's saved in Apple's Passwords app on a Mac can't be used on an Android phone, for example, so the user needs one for the phone too. With `device: 'other'` the browser asks for another device than the one it's running on, whatever [`passkeys.type`](#passkey-type-option) is. The user scans a QR code with their phone, or uses a security key. What it looks like is up to the browser. The generated page has a button for this.

Each passkey has an `id` and `transports`, a list of how the browser can reach it, for example `internal`, `hybrid` or `usb`. That's usually not enough for users to tell their passkeys apart, so the generated page also shows when each one was added. For that it needs a `createdAt` field in your model and in `allowedCredentialFields`. `yarn cedar setup auth dbAuth --passkeys` adds both. Without them, the page numbers the passkeys instead:

```prisma title="api/db/schema.prisma"
model UserCredential {
  // ...
  createdAt  DateTime @default(now())
}
```

```ts title="api/src/functions/auth.ts"
passkeys: {
  // ...
  allowedCredentialFields: ['createdAt'],
},
```

If you add the field to an app that already has passkeys, those get the time of the migration, not the time they were added.

#### Letting Users Name Their Passkeys

Users with more than one passkey can give them names, like "Work laptop". `yarn cedar setup auth dbAuth --passkeys` sets this up, and the generated page then has a "Rename" button for each passkey. In other apps, add a field to your model, run `yarn cedar prisma migrate dev`, and then add the field to `credentialFields`:

```prisma title="api/db/schema.prisma"
model UserCredential {
  // ...
  name       String?
}
```

```ts title="api/src/functions/auth.ts"
passkeys: {
  // ...
  credentialFields: {
    // ...
    name: 'name',
  },
},
```

`client.getPasskeys()` then returns a `name` for each passkey, which is `null` until the user has named it. Save one with `client.renamePasskey()`:

```tsx
await client?.renamePasskey(id, 'Work laptop')
```

A name can have up to 100 characters, and an empty one removes it. Users don't have to [confirm who they are](#confirming-who-the-user-is) to rename a passkey, because the name is only for display.

#### Showing Which Password Manager a Passkey Is In

Every passkey has an AAGUID, an ID for the password manager or the type of security key that it's in. It's the same for everyone who uses that product. With it, your page can show a name like "1Password" next to a passkey.

`yarn cedar setup auth dbAuth --passkeys` sets dbAuth up to save it. In other apps, add a field to your model, run `yarn cedar prisma migrate dev`, and then add the field to both `credentialFields` and `allowedCredentialFields`:

```prisma title="api/db/schema.prisma"
model UserCredential {
  // ...
  aaguid     String?
}
```

```ts title="api/src/functions/auth.ts"
passkeys: {
  // ...
  credentialFields: {
    // ...
    aaguid: 'aaguid',
  },
  allowedCredentialFields: ['createdAt', 'aaguid'],
},
```

If your `signup.handler()` [maps the fields](#signing-up-with-a-passkey) of `passkey.credential` one by one, add `aaguid` there too. Otherwise it isn't saved for users who sign up with a passkey.

`aaguid` is then included in what `client.getPasskeys()` returns. Browsers only send it when a passkey is created, so it's `null` for passkeys that were added before you had the field.

The generated page doesn't turn the AAGUIDs into names. To do that in your app:

- Get the names from FIDO's Convenience Metadata Service. [This guide](https://github.com/passkeydeveloper/passkey-authenticator-aaguids/wiki/RP-Fallback) describes how. Download the list on the api side and keep a copy of it, because the service limits how often you can ask for it.
- Look up the name when you show it, and only save the AAGUID. The names can change.
- Have a fallback, like the date. Some passkeys have the AAGUID `00000000-0000-0000-0000-000000000000`, which doesn't say anything, and new password managers might not be in the list yet.
- Only use it for display. dbAuth doesn't verify that the AAGUID is right, so don't base any security decisions on it.

A few things to know:

- Users have to [confirm who they are](#confirming-who-the-user-is) every time they add or delete a passkey. If they haven't, `client.register()` and `client.deletePasskey()` throw an error that has `confirmation_required` as its `code`. A user who closes the prompt that creates the passkey has to confirm again.
- Users can only see and delete their own passkeys. The public key and the signature counter aren't sent to the browser.
- `client.register()` throws if the device already has a passkey for the user. Credentials registered with Cedar v7 or earlier don't count, because they might not work for logins.
- `client.deletePasskey()` throws if the user has no password and this is their last passkey, because then they couldn't log in. This doesn't apply if your app uses [email links](#email-links). They can add another passkey first, or set a password with the [forgot password](#forgotpasswordhandler) flow. Credentials registered with Cedar v7 or earlier don't count here either.
- Users who can log in some other way, like with [OAuth](#oauth), don't need a passkey. dbAuth asks `passkeys.hasOtherLoginMethod()`. `yarn cedar setup auth dbAuth --passkeys --oauth google` generates one, or you can add it yourself:

  ```ts title="api/src/functions/auth.ts"
  passkeys: {
    // ...
    hasOtherLoginMethod: async (user) => {
      const identity = await db.oAuth.findFirst({ where: { userId: user.id } })
      return Boolean(identity)
    },
  },
  ```

- Deleting a passkey removes it from your database. The user is still logged in everywhere they were, and the passkey is still in their password manager, but it can't be used to log in.

### Confirming Who the User Is

Logged in users have to confirm who they are every time they:

- add or delete a passkey
- link or unlink an [OAuth](#oauth) account

Without this, anyone who gets hold of a logged in session could add a login method of their own, and keep access to the account for good.

Users can confirm in these ways:

| The user has     | On the web side                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A passkey        | `await client.confirmIdentity()`                                                                                                                               |
| A password       | `await client.confirmIdentity({ password })`, or [`confirmPassword(password)`](../how-to/oauth.md#confirming-who-the-user-is) if your app doesn't use passkeys |
| An email address | `await logIn({ emailLinkToken })`, if your app uses [email links](#email-links)                                                                                |
| An OAuth account | Navigate to `getOAuthUrl('google', { flow: 'confirm', returnTo })`. See [the OAuth how-to](../how-to/oauth.md#confirming-who-the-user-is)                      |

Then do what the user asked for. One confirmation is for one operation, and it has to be used within a minute. Logging in doesn't count as a confirmation, unless it's with an email link.

#### Your Own Sensitive Operations

You can ask for the same confirmation before users do something sensitive in your app, like changing their email address. If you use the forgot password flow, that's one you should protect, because whoever controls the email address can reset the password.

On the web side, call `client.confirmIdentity()` first:

```tsx
const { client } = useAuth()

const onSubmit = async ({ email }: { email: string }) => {
  try {
    await client?.confirmIdentity()
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e))
    return
  }

  await changeEmail({ variables: { email } })
}
```

Then check it on the api side with `isIdentityConfirmed()`. This is the part that makes it safe, because anyone can send a request to your api without calling `client.confirmIdentity()`:

```ts title="api/src/services/users/users.ts"
import { isIdentityConfirmed } from '@cedarjs/auth-dbauth-api'
import { context } from '@cedarjs/context'
import { ForbiddenError } from '@cedarjs/graphql-server'

import { cookieName } from 'src/lib/auth'
import { db } from 'src/lib/db'

export const changeEmail = ({ email }: { email: string }) => {
  if (!isIdentityConfirmed(context.request, cookieName)) {
    throw new ForbiddenError('Confirm who you are and try again')
  }

  return db.user.update({
    where: { id: context.currentUser.id },
    data: { email },
  })
}
```

`cookieName` is the `cookie.name` that you give to `DbAuthHandler`. In a function, pass the event or request that the function gets instead of `context.request`.

`isIdentityConfirmed()` doesn't use up the confirmation. It returns `true` until the confirmation expires, or until it's used to add or delete a passkey, or to link or unlink an OAuth account. It doesn't check who the user is either. Keep using `@requireAuth` and `requireAuth()` for that.

#### Changing When Users Have to Confirm

Pass `identityConfirmation` to `DbAuthHandler` to decide for yourself. If you use OAuth, pass the same object to `OAuthHandler`:

- `expires`: how long a confirmation is valid, in seconds. The default is 60.
- `isConfirmed()`: called before each of the four operations. Return `true` to let the user go ahead, or `false` to make them confirm. It replaces the default rule completely, so a confirmation is then valid until it expires, and not only once.

`isConfirmed()` gets an object with:

| Property      | Description                                                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `operation`   | `'addPasskey'`, `'deletePasskey'`, `'linkOAuthAccount'` or `'unlinkOAuthAccount'`                                                               |
| `user`        | The logged in user, from your database                                                                                                          |
| `session`     | What the session cookie holds: the fields in `allowedUserFields`, with the values they had when the user logged in                              |
| `request`     | The request, or the Lambda event                                                                                                                |
| `confirmedAt` | A `Date` with when the user last confirmed who they are in this session, or `undefined` if they haven't, or if it was longer ago than `expires` |

For example, this doesn't ask users who have logged in or confirmed who they are in the last five minutes:

```ts title="api/src/functions/auth.ts"
import type { IdentityConfirmationOptions } from '@cedarjs/auth-dbauth-api'

const FIVE_MINUTES = 5 * 60 * 1000

const loginOptions = {
  // Saves the time in the session, together with the user
  handler: (user) => ({ ...user, loggedInAt: Date.now() }),
  // ...
}

const identityConfirmation: IdentityConfirmationOptions = {
  expires: FIVE_MINUTES / 1000,
  isConfirmed: ({ session, confirmedAt }) => {
    const loggedInAt = Number(session.loggedInAt ?? 0)
    const lastSeen = Math.max(loggedInAt, confirmedAt?.getTime() ?? 0)

    return Date.now() - lastSeen < FIVE_MINUTES
  },
}

const authHandler = new DbAuthHandler(event, context, {
  // ...
  // Only these fields are saved in the session
  allowedUserFields: ['id', 'email', 'loggedInAt'],
  login: loginOptions,
  identityConfirmation,
})
```

If you use OAuth, also pass `allowedUserFields`, `login` and `identityConfirmation` to `OAuthHandler`.

Save the time in the session, like here, and not on the user in your database. A time in the database is the same for all of the user's sessions, so when the user logs in, someone with an old, stolen session could add a passkey too.

A few things to know:

- The confirmation only counts for the session it was made in, so it's gone when the user logs out.
- The error that `client.confirmIdentity()` throws has a `code`. It's `canceled` if the user closed the prompt, if it timed out, or if none of their passkeys are on the device, and `invalid_credentials` if the password is wrong. See [Telling Errors Apart](#telling-errors-apart) for the others.
- `changePassword()` doesn't need a confirmation, because it asks for the current password.
- Users who can't confirm in any of these ways, for example because they've lost their only passkey, can set a password with the [forgot password](#forgotpasswordhandler) flow and confirm with that.
- It doesn't protect against someone who can run code in the user's browser. They can wait for the user to confirm.
- The confirmation is stored in an encrypted, `HttpOnly` cookie named `identity-confirmation`. It has the attributes you configure in [`cookie`](#cookie-config), and `Path` defaults to `/`. The browser is told to remove it when it has been used, but the server doesn't keep track of used confirmations. Someone who copies both this cookie and the session cookie could use them until the confirmation expires.

## Two-Factor Login

dbAuth can ask users for a code before it logs them in, for example one from an authenticator app. dbAuth takes care of the step between the password and the login. Your app decides who has to enter a code, and checks it.

When a user has to enter a code, `logIn()` returns an error with [`errorCode`](#telling-errors-apart) set to `second_factor_required`. The user isn't logged in. The browser gets an encrypted, `HttpOnly` cookie named `pending-login`, which only says who has to enter a code. You ask for the code, and finish the login with `logIn({ secondFactorCode })`. It works the same for every way to log in.

A passkey is two factors on its own: the device it's on, and the fingerprint, face or PIN that unlocks it. If you only want to offer something stronger than a password, [passkeys](#passkeys) are easier for your users, and can't be phished like a code can.

### login.secondFactor

```ts title="api/src/functions/auth.ts"
import { verifyCode } from 'src/lib/twoFactor'

const loginOptions: DbAuthHandlerOptions['login'] = {
  secondFactor: {
    isRequired: ({ user, loginMethod }) => {
      return user.twoFactorEnabled && loginMethod !== 'passkey'
    },
    verify: ({ user, code }) => verifyCode(user.id, code),
  },
  // ...
}
```

| Option         | What it does                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isRequired()` | Decides if the user has to enter a code. They only get in without one if it returns `false`. `loginMethod` is `'password'`, `'passkey'`, `'emailLink'` or `'oauth'`.                                     |
| `verify()`     | Checks the code. The user is only logged in if it returns `true`. If it returns `false` they can try again. If it throws, `logIn()` returns the message, and `login_rejected` in `errorCode`.            |
| `sendCode()`   | Optional. Called when the user has to enter a code, so that you can send them one. You don't need it for authenticator apps. Limit how many codes you send. If it throws, `logIn()` returns the message. |
| `expires`      | Optional. How long the user has to enter the code, in seconds. Defaults to five minutes.                                                                                                                 |

If you use [OAuth](#oauth), pass the same `login` options to `OAuthHandler`. If you don't, users get in without a code when they log in with a provider. The same goes for code of your own that logs users in with `createLoginResponse()`.

[`login.handler()`](#loginhandler) is called when the user has entered the code.

### Codes from an Authenticator App

This example uses [`otpauth`](https://github.com/hectorm/otpauth) to check the codes. Add it to your api side:

```bash
yarn workspace api add otpauth
```

Users need three more fields. Don't add them to your GraphQL types:

```graphql title="api/db/schema.prisma"
model User {
  // ...
  twoFactorEnabled Boolean @default(false)
  twoFactorSecret  String?
  twoFactorCounter Int     @default(0)
}
```

There are only a million codes, so you have to limit how many times someone can guess. This uses `limitAttempts()` and `clearAttempts()` from [Limiting Attempts](#limiting-attempts):

```ts title="api/src/lib/twoFactor.ts"
import { TOTP } from 'otpauth'

import { clearAttempts, limitAttempts } from 'src/lib/attempts'
import { db } from 'src/lib/db'

// Use the same type as `User.id` has in your schema
export const verifyCode = async (userId: string, code: string) => {
  await limitAttempts('twoFactor', String(userId))

  const user = await db.user.findUnique({ where: { id: userId } })

  if (!user?.twoFactorSecret) {
    return false
  }

  const totp = new TOTP({ secret: user.twoFactorSecret })
  // Also accepts the code before and after the current one, because the clock on
  // the user's phone can be a bit off
  const delta = totp.validate({ token: code.replace(/\s/g, ''), window: 1 })

  if (delta === null) {
    return false
  }

  // A code can only be used once. This checks and saves it in a single query, so
  // that two requests can't use the same code at the same time
  const counter = totp.counter() + delta
  const { count } = await db.user.updateMany({
    where: { id: userId, twoFactorCounter: { lt: counter } },
    data: { twoFactorCounter: counter },
  })

  if (count === 0) {
    return false
  }

  await clearAttempts('twoFactor', String(userId))

  return true
}
```

Users turn it on by adding your app to their authenticator app, and then entering a code from it. They have to [confirm who they are](#your-own-sensitive-operations) first, so call `client.confirmIdentity()` before `startTwoFactor` and `disableTwoFactor`:

```ts title="api/src/graphql/twoFactor.sdl.ts"
export const schema = gql`
  type Mutation {
    startTwoFactor: String! @requireAuth
    enableTwoFactor(code: String!): Boolean! @requireAuth
    disableTwoFactor: Boolean! @requireAuth
  }
`
```

```ts title="api/src/services/twoFactor/twoFactor.ts"
import { Secret, TOTP } from 'otpauth'

import { isIdentityConfirmed } from '@cedarjs/auth-dbauth-api'
import { context } from '@cedarjs/context'
import { ForbiddenError, UserInputError } from '@cedarjs/graphql-server'

import { cookieName } from 'src/lib/auth'
import { db } from 'src/lib/db'
import { verifyCode } from 'src/lib/twoFactor'

const getConfirmedUser = () => {
  if (!isIdentityConfirmed(context.request, cookieName)) {
    throw new ForbiddenError('Confirm who you are and try again')
  }

  return getUser()
}

const getUser = () => {
  return db.user.findUniqueOrThrow({ where: { id: context.currentUser?.id } })
}

// Returns the address to show as a QR code. Two-factor login isn't on until the
// user has entered a code, which shows that their app works
export const startTwoFactor = async () => {
  const { id, email, twoFactorEnabled } = await getConfirmedUser()

  if (twoFactorEnabled) {
    throw new UserInputError('Two-factor login is already on')
  }

  const secret = new Secret().base32
  await db.user.update({ where: { id }, data: { twoFactorSecret: secret } })

  return new TOTP({ issuer: 'My App', label: email, secret }).toString()
}

export const enableTwoFactor = async ({ code }: { code: string }) => {
  const user = await getUser()

  if (!(await verifyCode(user.id, code))) {
    throw new UserInputError('The code is not correct')
  }

  await db.user.update({
    where: { id: user.id },
    data: { twoFactorEnabled: true },
  })

  return true
}

export const disableTwoFactor = async () => {
  const { id } = await getConfirmedUser()

  await db.user.update({
    where: { id },
    data: { twoFactorEnabled: false, twoFactorSecret: null },
  })

  return true
}
```

Show what `startTwoFactor` returns as a QR code. Make the QR code in the browser, and don't send the address to a service that makes them, because it contains the secret.

### The Page for the Code

Add a page where users enter the code, with a route named `twoFactor`:

```tsx title="web/src/pages/TwoFactorPage/TwoFactorPage.tsx"
import { Form, Label, Submit, TextField } from '@cedarjs/forms'
import { navigate, routes } from '@cedarjs/router'
import { Metadata } from '@cedarjs/web'
import { toast, Toaster } from '@cedarjs/web/toast'

import { useAuth } from 'src/auth'

const TwoFactorPage = () => {
  const { logIn } = useAuth()

  const onSubmit = async ({ code }: { code: string }) => {
    const response = await logIn({ secondFactorCode: code })

    if (response.error) {
      toast.error(response.error)

      if (response.errorCode === 'second_factor_expired') {
        navigate(routes.login())
      }
    } else {
      navigate(routes.home())
    }
  }

  return (
    <main>
      <Metadata title="Enter your code" />
      <Toaster />
      <h1>Enter the code from your authenticator app</h1>
      <Form onSubmit={onSubmit}>
        <Label name="code">Code</Label>
        <TextField
          name="code"
          autoComplete="one-time-code"
          inputMode="numeric"
          validation={{ required: true }}
          autoFocus
        />
        <Submit>Log in</Submit>
      </Form>
    </main>
  )
}

export default TwoFactorPage
```

Then send users there from the pages that call `logIn()`, which are the login page and the page for [email links](#email-links):

```tsx
const response = await logIn({ username: data.email, password: data.password })

if (response.errorCode === 'second_factor_required') {
  navigate(routes.twoFactor())
}
```

OAuth logins go to `redirects.error` with the `second_factor_required` code. If that's your login page, send them on from there:

```tsx title="web/src/pages/LoginPage/LoginPage.tsx"
const LoginPage = ({ error }: { error?: string }) => {
  // ...

  if (error === 'second_factor_required') {
    return <Redirect to={routes.twoFactor()} />
  }
```

### Good to Know

- Users who [reset their password](#resetpasswordhandler) aren't logged in automatically if they need a code. They log in with their new password and a code.
- New users aren't asked for a code when they sign up.
- If the user's username or password is changed before they enter the code, they have to start over.
- Someone who keeps guessing already knows the user's password. Email the user when `verifyCode()` stops them, and ask them to choose a new password.
- If people can sign up with an address that they haven't confirmed, don't let them turn on two-factor login until they have. Otherwise, someone who signs up with another person's address can keep that person from ever using it.
- Users lose their phones. Decide how they get back in before you turn this on. They can add a [passkey](#passkeys), or you can give them recovery codes. `verify()` can accept those as well. Save them hashed, and delete them when they have been used.
- Turning on two-factor login doesn't log out the user's other browsers. If you [save sessions in the database](#ending-sessions), you can end them with `sessions.endOthers()`.

## OAuth

dbAuth ships built-in OAuth login (Google, GitHub, and any OpenID Connect provider) as an opt-in feature, in the `@cedarjs/auth-dbauth-oauth` package. It's invisible to apps that don't enable it, and lives outside `DbAuthHandler`'s `login`/`signup`/etc dispatch table entirely — OAuth is a redirect flow, not a JSON API call, so it gets its own routes under `/auth/oauth`.

This section is a reference for the shape of the feature. For a full setup walkthrough — provider app registration, the Prisma schema change, generated login/signup buttons, an OIDC example, and a worked custom-strategy example — see the [OAuth how-to](../how-to/oauth.md).

### Setup

```bash
yarn cedar setup auth dbAuth --oauth google,github
```

`--oauth` (alias `-o`) takes a comma-separated list of providers. Cedar ships built-in support for `google` and `github`; any other provider is served by a [custom strategy](#oauth-custom-strategies) or, if it's OIDC-compliant, by `createOidcStrategy` and an issuer URL — no CLI flag needed for those, since they're configured directly in code. Setup adds an `OAuth` identity model to your Prisma schema, makes `hashedPassword`/`salt` on `User` optional, stubs the provider env vars into `.env`, and generates a variant of `api/src/functions/auth.ts` that dispatches `/auth/oauth` requests to an `OAuthHandler`. To change the providers later, re-run setup with a different `--oauth` list and let it overwrite `auth.ts`, which also replaces the changes you've made to that file. If you keep the file, the providers in it stay as they are.

### `OAuthHandler` and `OAuthHandlerOptions`

`OAuthHandler` wraps the same session-issuance path `DbAuthHandler` uses, so a successful OAuth login sets the identical session cookie a username/password login would. It's constructed per-request and accepts both a Lambda-style event and a Fetch `Request`, so it works from a function handler and from `@cedarjs/auth-dbauth-middleware`:

```ts
import { OAuthHandler } from '@cedarjs/auth-dbauth-oauth'

const oauthHandler = new OAuthHandler(event, context, {
  db,
  authModelAccessor: 'user',
  oauthModelAccessor: 'oAuth',
  authFields: { id: 'id', username: 'email', hashedPassword: 'hashedPassword' },
  providers: {/* provider key -> OAuthStrategy */},
  redirects: { afterLogin: '/', error: '/login' },
  // The same options that you pass to `DbAuthHandler`
  login: loginOptions,
  signup: {
    handler: ({ profile }) =>
      db.user.create({ data: { email: profile.email } }),
  },
  sessionExpires: 60 * 60 * 24 * 365 * 10,
  cookie: { attributes: cookieAttributes, name: cookieName },
  sessions,
})

return await oauthHandler.invoke()
```

`OAuthHandlerOptions` fields:

| Option                  | Description                                                                                                                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db`                    | Prisma client (or a compatible mock in tests).                                                                                                                                                                                                                                                  |
| `authModelAccessor`     | Property on `db` for the user table, e.g. `'user'` for `db.user`.                                                                                                                                                                                                                               |
| `oauthModelAccessor`    | Property on `db` for the identity table, e.g. `'oAuth'` for `db.oAuth`.                                                                                                                                                                                                                         |
| `oauthFields?`          | Field name mapping on the identity model. Unset fields default to `provider`, `providerUserId`, `userId`, `providerUsername`, `providerEmail`.                                                                                                                                                  |
| `authFields`            | `{ id, username, hashedPassword }` — matches the same fields used by `DbAuthHandler`. `hashedPassword` lets the `unlink` guard tell a password-protected account from a provider-only one.                                                                                                      |
| `allowedUserFields?`    | Fields allowed back to the client in the session cookie payload. Defaults to `['id', 'email']`.                                                                                                                                                                                                 |
| `providers`             | Configured providers, keyed by the path segment used in `/auth/oauth/{key}/...`.                                                                                                                                                                                                                |
| `basePath?`             | Defaults to `/auth/oauth`.                                                                                                                                                                                                                                                                      |
| `redirects`             | `{ afterLogin, afterSignup?, afterLink?, error }`. `afterSignup`/`afterLink` default to `afterLogin`. The error redirect gets `?error=<code>&provider=<name>` appended.                                                                                                                         |
| `login`                 | The same `login` options that you pass to `DbAuthHandler`. [`login.handler()`](#loginhandler) is called when an existing user logs in. The other options are ignored.                                                                                                                           |
| `passwords?`            | The same `passwords` that you pass to `DbAuthHandler`. See [`passwords.enabled`](#passwordsenabled).                                                                                                                                                                                            |
| `signup`                | `{ enabled?, handler }` or `{ enabled: false }` to disable the signup flow entirely.                                                                                                                                                                                                            |
| `sessionExpires`        | How long the minted session lasts, in seconds. Mirrors `DbAuthHandlerOptions['login'].expires`.                                                                                                                                                                                                 |
| `identityConfirmation?` | When users have to confirm who they are before they link or unlink an account. Pass the same object as to `DbAuthHandler`. See [Changing When Users Have to Confirm](#changing-when-users-have-to-confirm).                                                                                     |
| `sessions?`             | The same `sessions` that you pass to `DbAuthHandler`. See [Ending Sessions](#ending-sessions).                                                                                                                                                                                                  |
| `transactionExpires?`   | How long the OAuth transaction cookie (carrying `state`/PKCE/`nonce`) is valid for, in seconds. Defaults to 600 (10 minutes).                                                                                                                                                                   |
| `cookie?`               | Cookie config applied to both the session cookie and the transaction cookie.                                                                                                                                                                                                                    |
| `transactionCookie?`    | Cookie config for just the OAuth transaction cookie, overriding `cookie` for that cookie only. Needed for a provider with a cross-site `form_post` callback (e.g. Apple), which requires `SameSite: 'None'` on the transaction cookie without loosening the session cookie's `SameSite` policy. |
| `cors?`                 | CORS config, same shape as `DbAuthHandlerOptions.cors`.                                                                                                                                                                                                                                         |
| `trustedOrigins?`       | Extra origins trusted for the `unlink` route's `POST` request, on top of the request's own host and any origins already listed in `cors.origin`. Same shape and semantics as `DbAuthHandlerOptions.trustedOrigins` — see [`trustedOrigins`](#trustedorigins).                                   |

### Routes

Every route lives under `basePath` (`/auth/oauth` by default), keyed by provider:

| Route                                                               | Method          | Behavior                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{basePath}/{provider}/authorize?flow=login\|signup\|link\|confirm` | `GET`           | Redirects to the provider's authorization endpoint. `flow` defaults to `login`.                                                                                                                                                                                              |
| `{basePath}/{provider}/callback`                                    | `GET` or `POST` | The provider's registered redirect URI. `POST` supports `form_post` callbacks (Apple-shaped providers). Redirects to `redirects.afterLogin`/`afterSignup`/`afterLink` on success, or `redirects.error` on failure.                                                           |
| `{basePath}/{provider}/unlink`                                      | `POST`          | Removes a linked identity from the current session's user. Requires a valid session cookie, that the user has [confirmed who they are](#confirming-who-the-user-is), and a trusted request `Origin` — see [`trustedOrigins`](#trustedorigins). Returns JSON, not a redirect. |

The `link` and `confirm` flows come back to the page in the `returnTo` query param if there is one, both when they succeed and when they fail. It has to be a path in your app. See [Coming back to the same page](../how-to/oauth.md#coming-back-to-the-same-page).

The web client (`@cedarjs/auth-dbauth-web/oauth`) builds these URLs for you — see the [how-to](../how-to/oauth.md#generated-pages-and-the-web-client-api) for `getOAuthUrl`, `confirmPassword`, `unlinkOAuthProvider`, and `getOAuthError`.

### Error codes

Every `OAuthErrorCode` that can appear on the error redirect's `?error=` param, or in the `unlink` route's JSON body:

`unknown_provider`, `invalid_state`, `provider_error`, `unknown_identity`, `login_rejected`, `second_factor_required`, `email_in_use`, `identity_in_use`, `not_authenticated`, `account_changed`, `confirmation_required`, `flow_not_enabled`, `cannot_unlink_last_identity`, `untrusted_origin`, `server_error`.

Exception text from a strategy, `login.handler()` or an unexpected error is never sent to the client — only one of these stable codes is. See the [how-to's error table](../how-to/oauth.md#how-the-flows-work) for what triggers each one.

### OAuth Custom Strategies

Google and GitHub ship as built-in strategies, but both are written entirely against the same public `OAuthStrategy` interface available to userland code — there's no private back door either one uses that a custom strategy can't:

```ts
interface OAuthStrategy {
  name: string
  redirectUri: string
  usesOidc?: boolean
  getAuthorizationUrl(ctx: OAuthAuthorizationContext): Promise<URL> | URL
  handleCallback(ctx: OAuthCallbackContext): Promise<OAuthUserInfo>
}
```

- **`getAuthorizationUrl(ctx)`** builds the URL to redirect the browser to. `ctx` (`OAuthAuthorizationContext`) carries the handler-generated `state`, PKCE `codeVerifier`/`codeChallenge`, and — when `usesOidc` is `true` — `nonce`, plus `provider`, `redirectUri`, and `flow`.
- **`handleCallback(ctx)`** completes the token exchange and returns an `OAuthUserInfo` (`{ providerUserId, email?, emailVerified?, username?, raw? }`). `ctx` (`OAuthCallbackContext`) adds `query` and `form` — parsed query-string and `application/x-www-form-urlencoded` body params respectively, so a `form_post` callback (Apple) is fully readable. Throwing aborts the flow with `provider_error`.

For an OIDC-compliant provider, `createOidcStrategy(preset, credentials)` builds a complete `OAuthStrategy` from a `ProviderPreset` (`{ name, issuer, scope }`) — no custom code needed. `googleProvider` is `createOidcStrategy(GOOGLE_PRESET, credentials)`.

`providerUserId` is the only field account lookup ever keys on — never `email` or `username`. For an OIDC strategy it must be the id_token's validated `sub` claim; for a non-OIDC strategy (GitHub, or a Facebook/Apple-shaped custom strategy) it must be the provider's immutable user id, stringified.

See the [how-to's custom-strategy walkthrough](../how-to/oauth.md#writing-a-custom-strategy) for a full worked Facebook example and notes on what an Apple-shaped provider needs (a dynamically computed client secret, `form_post` callbacks, the one-time `user` form field).

### SSR / middleware wiring

Apps using `@cedarjs/auth-dbauth-middleware` pass an `oauthHandler` to `initDbAuthMiddleware`, built by wrapping `OAuthHandler`'s `invoke()`, next to the [`sessions`](#ending-sessions) option — see the [how-to's middleware section](../how-to/oauth.md#ssr--middleware-wiring).
