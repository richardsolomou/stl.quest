/**
 * Order confirmations shaped like the Bambu Lab EU store's, with made-up order numbers, people, and addresses. Each is
 * what pasting the email gives: plain text copied from a mail app, or the message's HTML source.
 */

export const BAMBU_LAB_EU_TEXT = `Bambu Lab EU Store
Order #TEST-0001

Thank you for your purchase!
Hi Alex, we're getting your order ready to be shipped. We will notify you when it has been sent.

View your order or Visit our store

Order summary

PLA Basic × 2
Gray (10103) / Refill / 1 kg
€33.98

PLA Matte × 1
Charcoal (11101) / Filament with spool / 1 kg
€21.99

PETG HF × 3
Black (33102) / Refill / 1 kg
€59.97

Textured PEI Plate × 1
€29.99

Subtotal
€145.93
Shipping
€0.00
Taxes
€23.30
Total
€145.93 EUR

Customer information
Shipping address
Alex Example
1 Example Street
10115 Example City
Germany
`

/** The German store prints Bambu Lab's German colour names, beside the same codes. */
export const BAMBU_LAB_EU_GERMAN_TEXT = `Bambu Lab EU Store
Bestellung #TEST-0002

Vielen Dank für Ihren Einkauf!

Bestellübersicht

PLA Basic - Jade-Weiß (10100) / Nachfüllung / 1 kg × 1
16,99 €

PLA Basic - Grau (10103) / Filament mit Spule / 1 kg × 2
39,98 €

Zwischensumme
56,97 €
Gesamt
56,97 € EUR
`

/** The French store prints Bambu Lab's French colour names, beside the same codes. */
export const BAMBU_LAB_EU_FRENCH_TEXT = `Bambu Lab EU Store
Commande #TEST-0004

Merci pour votre achat !

Récapitulatif de la commande

PLA Basic × 2
Blanc de jade (10100) / Recharge / 1 kg
33,98 €

PLA Matte × 1
Anthracite (11101) / Filament avec bobine / 1 kg
21,99 €

PETG HF × 1
Noir (33102) / Recharge / 1 kg
19,99 €

Sous-total
75,96 €
Expédition
0,00 €
Total
75,96 € EUR
`

export const BAMBU_LAB_EU_HTML = `<!DOCTYPE html>
<html><head><title>Order #TEST-0003 confirmed</title><style>.price{font-weight:600}</style></head>
<body>
<table class="row">
  <tr><td><img src="https://example.com/logo.png" alt="Bambu Lab"></td><td>Order #TEST-0003</td></tr>
</table>
<h2>Order summary</h2>
<table class="row">
  <tr class="order-list__item">
    <td><img src="https://example.com/pla-basic.jpg" alt=""></td>
    <td><span class="order-list__item-title">PLA Basic&nbsp;&times;&nbsp;4</span><br>
      <span class="order-list__item-variant">Bambu Green (10501) / Refill / 1 kg</span></td>
    <td><p class="order-list__item-price">&euro;67.96</p></td>
  </tr>
  <tr class="order-list__item">
    <td><img src="https://example.com/silk.jpg" alt=""></td>
    <td><span class="order-list__item-title">PLA Silk+&nbsp;&times;&nbsp;1</span><br>
      <span class="order-list__item-variant">Gold (13405) / Filament with spool / 1 kg</span></td>
    <td><p class="order-list__item-price"><del>&euro;29.99</del></p><p class="order-list__item-price">&euro;24.99</p></td>
  </tr>
</table>
<table class="row subtotal-lines">
  <tr><td><p>Subtotal</p></td><td><strong>&euro;92.95</strong></td></tr>
  <tr><td><p>Total</p></td><td><strong>&euro;92.95 EUR</strong></td></tr>
</table>
<p class="disclaimer">If you have any questions, reply to this email or contact us. &copy; Bambu Lab</p>
</body></html>
`

/** The HTML above as a mail client's "show original" gives it: quoted-printable, with soft line breaks. */
export const BAMBU_LAB_EU_QUOTED_PRINTABLE = `Content-Type: text/html; charset="utf-8"
Content-Transfer-Encoding: quoted-printable

<table><tr><td><span>Bambu Lab</span></td></tr>
<tr><td><span class=3D"order-list__item-title">PLA Basic =C3=97 2</span><br>=
<span class=3D"order-list__item-variant">Gray (10103) / Refill / 1 kg</span></td>=
<td>=E2=82=AC33.98</td></tr></table>
`

/*
 * Synthetic order confirmations: no real Formlabs or Elegoo email was available, so these follow Shopify's default
 * order-confirmation layout, which both shops use, with product titles and variants taken from each shop's own
 * catalogue. Order numbers are made up.
 */

/** A Formlabs EU order: two resins of different revisions, and a resin tank that is no consumable. Synthetic. */
export const FORMLABS_EU_TEXT = `Subject: Order FL-TEST-0001 confirmed

Formlabs.com Store
Order FL-TEST-0001

Thank you for your order!
Expected ship date: 15 January

Order summary

Grey Resin V5 × 2
1 L - Form 4
€239.58

Clear Resin V4.1 (Form 3) × 1
1 L - Form 3
€181.50

Form 4 Resin Tank × 1
€143.99

Subtotal
€565.07
Shipping
€0.00
Total
€565.07 EUR
`

/** A Formlabs UK order, priced in pounds. Synthetic. */
export const FORMLABS_UK_TEXT = `Subject: Order FL-TEST-0002 confirmed

Formlabs.com Store
Order FL-TEST-0002

Thank you for your order!
Expected ship date: 15 January

Order summary

Grey Resin V5 × 1
1 L - Form 4
£94.80

Subtotal
£94.80
Shipping
£0.00
Total
£94.80 GBP
`

/** An Elegoo EU order: filament refills and spools named by colour alone, and resin sold by mass. Synthetic. */
export const ELEGOO_EU_TEXT = `Subject: Order #TEST-0001 confirmed

ELEGOO EU
Order #TEST-0001

Thank you for your purchase!

Order summary

PLA Basic Refill × 2
Refill / Cyan
€24,98

PLA Basic Refill × 1
Filament with spool / Grey
€14,49

ABS-Like Resin V3.0 × 1
1KG / #Grey
€18,99

Subtotal
€58,46
Shipping
€0,00
Total
€58,46 EUR
`

/** The German Elegoo shop's order, with German product and colour names. Synthetic. */
export const ELEGOO_DE_TEXT = `Subject: Bestellung #TEST-0002 bestätigt

ELEGOO DE
Bestellung #TEST-0002

Vielen Dank für deine Bestellung!

Bestellübersicht

PLA Basic Nachfüllpack × 1
Nachfüllpack / Grau
€12,49

ABS-ähnliches Harz V3.0 × 2
1KG / #Grau
€37,98

Zwischensumme
€50,47
Versand
€0,00
Gesamt
€50,47 EUR
`
