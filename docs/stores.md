# Online stores

Connect a Shopify store under **Settings → Online stores**. Each order the store marks as paid arrives by webhook, and the products it names appear in the **Products** list, where you choose what each one prints as: the request whose model file it prints, the material it prints in, or that it is not printed at all.

Only a workspace admin can connect, disconnect, or change a store. STL Quest only receives paid orders; it never changes an order, a product, or a fulfilment in the store.

## The credentials, told apart

A Shopify app has up to three credentials, and they do different jobs:

| Credential             | What it is for                                                                                                                        | Needed                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Client ID              | Names the app when STL Quest asks Shopify for a short-lived Admin API token.                                                          | Always                                  |
| Client secret          | Signs every webhook Shopify sends. STL Quest checks the signature of each delivery with it, and asks for Admin API tokens with it.    | Always                                  |
| Admin API access token | A lasting token for the Admin API, which STL Quest uses to set up and remove its webhook. Only apps made in the store admin have one. | Only for an app made in the store admin |

The Admin API access token never signs webhooks: a delivery signed with anything but the client secret is refused. STL Quest keeps all three encrypted with the other integration secrets and never shows them again.

## Make the Shopify app

Shopify makes new custom apps in the Dev Dashboard. Make it in the organization that owns the store, since only then can the app get its Admin API token from its client ID and secret.

1. Open the [Dev Dashboard](https://dev.shopify.com/dashboard) and create an app.
2. Create a version of the app with the Admin API scope **`read_orders`**. That is the only scope STL Quest uses: it lets the app subscribe to the paid-order webhook.
3. Order webhooks carry the buyer's details, which Shopify treats as protected customer data. Under **API access requests**, request access to protected customer data for the app, with the reason that orders become print requests.
4. Release the version and install the app on the store.
5. In the app's **Settings**, copy the **Client ID** and the **Secret**.

An app made in the store admin before 2026 (**Settings → Apps → Develop apps**) works too. Give it the same `read_orders` scope, install it, and copy its **API key** as the client ID, its **API secret key** as the client secret, and its **Admin API access token**.

## Connect

1. Open **Settings → Online stores** and choose **Connect store**.
2. Enter the store's `myshopify.com` address, such as `my-shop.myshopify.com`. A custom domain does not work, since only the `myshopify.com` address serves the Admin API.
3. Enter the client ID and client secret, and the Admin API access token if the app has one.
4. Choose **Connect**. STL Quest asks Shopify for a token, then subscribes to the `orders/paid` webhook (Admin API version `2026-10`) at `https://<your STL Quest>/api/stores/shopify/<connection>`, including any `BASE_PATH`. Nothing is kept when Shopify refuses; the dialog shows what Shopify said.

Shopify only delivers webhooks to a public `https` address, so STL Quest must be reachable from the internet at its public URL. The store shows **Receiving** once the first paid order arrives.

**Disconnect** removes the webhook from the store and forgets the store, its products, and what they print as. If the store cannot be reached, STL Quest forgets it anyway; remove the webhook from the app in Shopify yourself.

## Products

The **Products** list shows each product that a paid order named, with how many orders named it. Choose a product to decide what it prints as; each choice saves as you make it:

- **Model**: a request whose model file this product prints. Archived requests count, so a finished print can be the model for every later order. Deleting that request clears the model.
- **Material**: a filament or resin that is not archived, or the default material of the print type. A material archived after you chose it shows as no longer in use until you choose another. Deleting the archived material clears it from every product first; its delete dialog counts them.
- **Print this product**: turn it off for products you sell without printing them. The product keeps its model and material, so turning it back on restores them.

## Requests from orders

Each line of a paid order becomes a request in the **Queue**, unless its product is not printed. A line without a product, such as a custom item, is only recorded. A product nobody has chosen for yet is printed, so no order waits on a choice.

- **Name and copies**: the product's title, with the variant the buyer chose, such as `Dragon — Red / Large`, and the line's quantity as copies. A line for more than 50 copies asks for 50, the most a request holds, and its notes say how many were ordered.
- **Notes**: the store and order number, such as `Shopify order #1001`, then each named option the buyer chose or typed, such as an engraving. Options whose name starts with `_` are the storefront's own and are left out.
- **Link**: the order in the store's admin, so the request opens the order it came from.
- **Requester**: the buyer, as a contact without an account, when the order names them and a valid email. Otherwise the request is the workspace owner's.
- **Material and print type**: the product's material, with its print type. A product without one takes the filament or resin that one of the line's options names, by its name, the last part of its name, or its colour, when exactly one material in use matches. Otherwise the request takes the workspace's print type when it prints only one, and that type's default material.
- **Model**: a copy of the product's model file, made after STL Quest answers the store, since a store waits only seconds for an answer. A product without a model makes requests without one, which wait for it: choosing a model for the product later copies it to every request of that product still without one. A copy that a restart interrupts finishes when STL Quest starts again. A copy that fails, such as while storage is unavailable, is dropped and reported, and the request waits for the product's model to be chosen again.

Deleting a request leaves its order line recorded, so the same order arriving again makes nothing.

## How deliveries are checked

- STL Quest reads at most 2 MB of each delivery, then checks its `X-Shopify-Hmac-Sha256` signature against the client secret before it parses anything. A bad or missing signature, an unknown connection, or a provider that does not match the URL gets 401 and nothing is recorded.
- Only `orders/paid` deliveries are read. Any other topic Shopify sends is acknowledged with 204 and dropped, so Shopify stops retrying it. A signed paid order that does not have the shape STL Quest expects is acknowledged too, and the server logs a `store_order_unreadable` warning.
- Each order line is recorded once, by its order and line ID, so a delivery Shopify retries or replays records nothing new.
- Each connection takes at most 120 deliveries a minute, on each replica; more get 429 and Shopify retries them later.

A reverse proxy must let `POST /api/stores/` through without an origin check or a login wall, as for [the other integrations](deployment.md).
