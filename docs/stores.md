# Online stores

Connect a Shopify or WooCommerce store under **Settings → Online stores**. Each order the store marks as paid arrives by webhook, and the products it names appear in the **Products** list, where you choose what each one prints as: the request whose model file it prints, the material it prints in, or that it is not printed at all.

Only a workspace admin can connect, disconnect, or change a store. STL Quest only receives paid orders; it never changes an order, a product, or a fulfilment in the store.

## Shopify

### The credentials, told apart

A Shopify app has up to three credentials, and they do different jobs:

| Credential             | What it is for                                                                                                                        | Needed                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Client ID              | Names the app when STL Quest asks Shopify for a short-lived Admin API token.                                                          | Always                                  |
| Client secret          | Signs every webhook Shopify sends. STL Quest checks the signature of each delivery with it, and asks for Admin API tokens with it.    | Always                                  |
| Admin API access token | A lasting token for the Admin API, which STL Quest uses to set up and remove its webhook. Only apps made in the store admin have one. | Only for an app made in the store admin |

The Admin API access token never signs webhooks: a delivery signed with anything but the client secret is refused. STL Quest keeps all three encrypted with the other integration secrets and never shows them again.

### Make the Shopify app

Shopify makes new custom apps in the Dev Dashboard. Make it in the organization that owns the store, since only then can the app get its Admin API token from its client ID and secret.

1. Open the [Dev Dashboard](https://dev.shopify.com/dashboard) and create an app.
2. Create a version of the app with the Admin API scope **`read_orders`**. That is the only scope STL Quest uses: it lets the app subscribe to the paid-order webhook.
3. Order webhooks carry the buyer's details, which Shopify treats as protected customer data. Under **API access requests**, request access to protected customer data for the app, with the reason that orders become print requests.
4. Release the version and install the app on the store.
5. In the app's **Settings**, copy the **Client ID** and the **Secret**.

An app made in the store admin before 2026 (**Settings → Apps → Develop apps**) works too. Give it the same `read_orders` scope, install it, and copy its **API key** as the client ID, its **API secret key** as the client secret, and its **Admin API access token**.

### Connect a Shopify store

1. Open **Settings → Online stores**, choose **Connect store**, and keep **Shopify** chosen.
2. Enter the store's `myshopify.com` address, such as `my-shop.myshopify.com`. A custom domain does not work, since only the `myshopify.com` address serves the Admin API.
3. Enter the client ID and client secret, and the Admin API access token if the app has one.
4. Choose **Connect**. STL Quest asks Shopify for a token, then subscribes to the `orders/paid` webhook (Admin API version `2026-10`) at `https://<your STL Quest>/api/stores/shopify/<connection>`, including any `BASE_PATH`. Nothing is kept when Shopify refuses; the dialog shows what Shopify said.

Shopify only delivers webhooks to a public `https` address, so STL Quest must be reachable from the internet at its public URL. The store shows **Receiving** once the first paid order arrives.

**Disconnect** removes the webhook from the store and forgets the store, its products, and what they print as. If the store cannot be reached, STL Quest forgets it anyway; remove the webhook from the app in Shopify yourself.

## WooCommerce

### The credentials, told apart

| Credential      | What it is for                                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consumer key    | Names the REST API key STL Quest uses to add and remove its webhook.                                                                                      |
| Consumer secret | Proves the key. STL Quest sends the key and secret only over `https`, as HTTP Basic authentication.                                                       |
| Webhook secret  | Signs every order WooCommerce sends. STL Quest chooses a new random one for each connection when it adds the webhook, so there is nothing to copy for it. |

STL Quest keeps all three encrypted with the other integration secrets and never shows them again. A delivery signed with the consumer secret, or with anything but the webhook secret, is refused.

### Make the REST API key

1. In the WordPress admin, open **WooCommerce → Settings → Advanced → REST API** and choose **Add key**.
2. Give it a description, choose the user it acts as, and set **Permissions** to **Read/Write**. Read/Write is needed because adding a webhook writes to the site; STL Quest only ever adds and removes its own webhook.
3. Choose **Generate API key** and copy the **Consumer key** and **Consumer secret**. WooCommerce shows the secret only once.

The REST API needs pretty permalinks (**Settings → Permalinks**, anything but **Plain**), and the site must serve `https`.

### Connect a WooCommerce store

1. Open **Settings → Online stores**, choose **Connect store**, and choose **WooCommerce**.
2. Enter the site's `https://` address, such as `https://shop.example.com`. When WordPress runs in a folder, include it, such as `https://example.com/store`.
3. Enter the consumer key and consumer secret.
4. Choose **Connect**. STL Quest adds an active webhook named **STL Quest paid orders** for the `order.updated` topic at `https://<your STL Quest>/api/stores/woocommerce/<connection>`, including any `BASE_PATH`, signed with a secret it chose. Nothing is kept when the site refuses; the dialog shows what WooCommerce said.

WooCommerce sends an order update each time an order changes. STL Quest reads an order once it is **Processing** or **Completed**, the statuses WooCommerce gives a paid order, so a cash-on-delivery order counts once it is marked processing. WooCommerce never sends a failed delivery again, and disables the webhook after several fail in a row. So STL Quest must be reachable from the internet at its public URL, and WordPress only delivers to a public address on port 443, 80 or 8080. After an outage, turn the webhook back on under **WooCommerce → Settings → Advanced → Webhooks**.

When the hosted service connects to a site, it refuses an address on a private network. A self-hosted install can reach a site on its own network; type its `https://` to name a host without a dot, such as `https://wordpress:8443`.

**Disconnect** deletes the webhook from the site and forgets the store, its products, and what they print as. If the site cannot be reached, STL Quest forgets it anyway; delete the webhook under **WooCommerce → Settings → Advanced → Webhooks** yourself.

## Products

The **Products** list shows each product that a paid order named, with how many orders named it. Choose a product to decide what it prints as; each choice saves as you make it:

- **Model**: a request whose model file this product prints. Archived requests count, so a finished print can be the model for every later order. Deleting that request clears the model.
- **Material**: a filament or resin that is not archived, or the default material of the print type. A material archived after you chose it shows as no longer in use until you choose another. Deleting the archived material clears it from every product first; its delete dialog counts them.
- **Print this product**: turn it off for products you sell without printing them. The product keeps its model and material, so turning it back on restores them.

## How deliveries are checked

- STL Quest reads at most 2 MB of each delivery, then checks its signature before it parses anything: Shopify's `X-Shopify-Hmac-Sha256` against the client secret, and WooCommerce's `X-WC-Webhook-Signature` against the webhook secret. A bad or missing signature, an unknown connection, or a provider that does not match the URL gets 401 and nothing is recorded. WooCommerce checks the webhook with an unsigned ping each time it is saved: a body of `webhook_id=` and the webhook's ID gets 200 and records nothing. The first ping, sent before the connection is kept, gets 401, which WooCommerce ignores.
- Only paid orders are read: Shopify's `orders/paid` deliveries, and WooCommerce's `order.updated` deliveries of an order that is processing or completed. Anything else the store sends is acknowledged with 204 and dropped, so the store stops retrying it. A signed paid order that does not have the shape STL Quest expects is acknowledged too, and the server logs a `store_order_unreadable` warning.
- Each order line is recorded once, by its order and line ID, so a delivery the store retries or replays, or a later update of the same order, records nothing new.
- Each connection takes at most 120 refused deliveries a minute, on each replica; past that, every delivery gets 429 until the minute ends. A signed delivery never counts, since WooCommerce never sends a refused one again.

A reverse proxy must let `POST /api/stores/` through without an origin check or a login wall, as for [the other integrations](deployment.md).
