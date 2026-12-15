[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cloudflare/templates/tree/main/email-routing-template)

# Email Routing Worker

Accept mail for afwerx.dev and post each attachment to the Course Assistant site.

<!-- dash-content-start -->

Cloudflare Email Routing's catch-all already delivers afwerx.dev mail to this Worker. The Worker posts each attachment to the site with the recipient local-part. It does not forward mail to Gmail. If the site is down, the Worker logs the failure and still accepts the message.

The site files only test@afwerx.dev, onto the device named Test. Every other local-part is ignored there.

It uses [Email Routing](https://developers.cloudflare.com/email-service/email-routing/) for inbound delivery, a [Workers email handler](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/) for the post, and [Workers Assets](https://developers.cloudflare.com/workers/static-assets/) for the setup page.

<!-- dash-content-end -->

![Email Routing Worker setup page](./preview.png)

## How it works

1. Email Routing's catch-all delivers each afwerx.dev message to this Worker.
2. The Worker posts every attachment to `SITE_INGEST_URL` with the recipient local-part and the `AFWERX_MAIL_SECRET` header.
3. The site files `test` onto the Test device. `jake`, `flaria`, and every other local-part are accepted here and ignored there.
4. A failed post is logged. The message is not forwarded and not rejected.

`addresses` stays commented out in `wrangler.jsonc`. The catch-all is already set in the Cloudflare dashboard, and a deploy must not replace those rules.

The shared secret is a Worker secret (`wrangler secret put AFWERX_MAIL_SECRET`). It is not a var in `wrangler.jsonc`.

## Develop locally

```sh
npm install
npm run dev
```

The local HTTP page shows setup guidance. To test incoming email handling, use the Email Routing local-development instructions in the [Cloudflare documentation](https://developers.cloudflare.com/email-service/local-development/routing/).

A live preview is provisioned during template review at [email-routing-template.templates.workers.dev](https://email-routing-template.templates.workers.dev).

## Test

```sh
npm test
npm run check
```

## Deploy

```sh
npm run deploy
```

After deployment, mail to any afwerx.dev address is accepted. Only an attachment sent to test@afwerx.dev is filed, and only after the site is receiving with the same secret.
