# Give each person a role

Each person who opens the app in the Shopify admin gets a role:

| Role   | Permitted actions                                                                    |
| ------ | ------------------------------------------------------------------------------------ |
| Viewer | Read the reports, the filters, the rules, the API keys and the people                |
| Editor | Also change and publish the filters and the rules                                    |
| Owner  | Also make and delete API keys and webhooks, and change the role of each other person |

- The first person who opens the app is an owner, and so is the owner of the Shopify account. Each other person starts as an editor.
- An owner changes a role [in the app](app.md#people-and-keys), or with `PUT /v1/people/{id}` and `{ "role": "viewer" }`. `GET /v1/people` lists the people.
- A store always keeps one owner who came from Shopify.
- Primrow asks Shopify for the name and the email address of a person one time, when the person opens the app for the first time. It deletes them together with the data of the store.
- A secret key has no role. It can do all that an owner can do, but it cannot read or change the people, and it cannot make or delete keys. Only a person can do this. A secret key can make and delete [webhooks](rules.md#get-a-message-for-each-publication), because the server of a merchant needs this. A webhook gives no access to the store.

## Sign in without Shopify

A person can also sign in at the address of your server, with a link in an email. The page there shows the people and the API keys of each store that gave access. Set these four settings:

| Setting           | Value                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`      | The address of your server in a browser, such as `https://search.example.com`                             |
| `SMTP_URL`        | Your email server, such as `smtps://user:password@mail.example.com`                                       |
| `EMAIL_FROM`      | The sender of the emails, such as `Primrow <primrow@example.com>`                                         |
| `TRUSTED_PROXIES` | [The number of proxies in front of your server](self-hosting.md#tell-the-server-about-your-proxy), or `0` |

- **An owner must permit it for each person** on the page of the app, or with `PUT /v1/people/{id}` with `{ "signIn": true }`. Shopify does not tell Primrow when a person leaves your company, so also send `"signIn": false` when this occurs. It operates immediately. The sessions of the person also end, but not while a different merchant on your server permits the same address.
- **When the merchant removes the last app of the store from Shopify,** nobody can sign in to this store or use an old session. Each person keeps the access to other stores. [All of it comes back](shopify.md#when-a-store-leaves) when the merchant opens the app again before the deletion.
- **An owner can invite an address** on the page of the app, or with `POST /v1/people` with `{ "email": "...", "role": "viewer" }`. Primrow does not send an invitation, so tell the person the address of your server. `DELETE /v1/people/{id}` removes an invited person. In the answer of `GET /v1/people`, `invitedBy` has the IDs of all people who led to the invitation, and the last one invited the person. `raisedBy` has the IDs of the people who led to a higher role or to the sign-in, and the last one gave it. A person keeps the access when you remove one of the people in these two lists, so [examine who still needs it](app.md#people-and-keys).
- **The API keys of a person who leaves continue to operate,** because a website can use them. In the answer of `GET /v1/keys`, `madeBy` has the ID of the person who made each key. `invitedBy` has the IDs of all people who led to the access of this person. They are absent when Primrow does not know them. [Replace the keys of this person](app.md#people-and-keys). The webhooks of this person also continue, and [the page names them](app.md#people-and-keys).
- `POST /auth/link` sends the link. It operates one time, and usually for 15 minutes. `POST /auth/session` uses it and sets a cookie for 14 days.
- With the cookie, also send the ID of the store in the header `Primrow-Store`. `GET /auth/session` lists the stores.
- One client can ask for 30 links at once, and then for one each 5 seconds. A sign-in with a link also uses this limit. A sign-in with Google has its own limit of the same size. Without `TRUSTED_PROXIES`, all people would share the limit, so the server then refuses to start.
- While three links of one address can still be used, the address gets no more emails. It gets 20 emails in 24 hours, and then one each hour. The links of these last emails operate for 60 minutes, so there is a link while you wait for the next email. When an owner removes a person and invites them again, the old links end but the number stays. The person can then wait for an hour.
- The new people whom one merchant invited get 100 emails together in 24 hours. After the first sign-in of a person, their emails do not use this number. A new person who gets no email can try again the next day, or [sign in with Google](#sign-in-with-google).
- Primrow does not tell a person that a limit is the reason, because the answer of `POST /auth/link` is always the same. For these limits, it keeps a hash of each address for approximately 24 hours, also after you removed the person.

### Sign in with Google

People can also use a Google account. This is optional, and it needs the four settings above.

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), make an OAuth client of the type **Web application**.
2. Add the redirect URI `https://search.example.com/auth/google/callback`, with your `PUBLIC_URL` at the start.
3. On the page [Audience](https://console.cloud.google.com/auth/audience), select who can use the client. With the status **Testing**, Google accepts only the test users in your list, 100 at most. For all other people, select **Publish app**.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and start the server again.

- An owner must permit the address first, as for the link.
- Primrow asks Google only for the email address. It stores no token of Google.
- It accepts a Gmail address, and an address of a company that uses Google Workspace. For each other address, [Google cannot prove who owns it now](https://developers.google.com/identity/sign-in/web/backend-auth), so the person must use the link by email.
