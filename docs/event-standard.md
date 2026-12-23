# The Aerie event standard

Aerie reads what your project already sends to Google Analytics 4. It has no
tracking script of its own. To fill in the funnel, a project needs four events,
each sent once, at the moment the thing really happens.

| Step | Event | When to send it | Parameters |
| --- | --- | --- | --- |
| Signed up | `sign_up` | A new account has been created. Not on sign-in. | `method`: `google`, `password`, … |
| Activated | `activate` | The first time this person gets real value. Once per person. | `action`: what they did, e.g. `first_export` |
| Started paying | `begin_checkout` | The checkout opens. | `plan`, `value`, `currency` |
| Paid | `purchase` | The first payment succeeds. Never for a free trial, an "active" status or a renewal. | `transaction_id`, `value`, `currency`, `plan` |

Visits need nothing extra: GA4 records them by itself. `begin_checkout` is
recorded for later use and is not shown in the funnel yet.

## Rules

1. **Already send your own names? Keep them.** Tell Aerie which event means which
   step (project → From visit to paid → Event names). Without that, Aerie looks for the names
   above and a few common ones (`signup`, `account_created`, `activated`, …) and
   uses only one per step, so sending two never counts anyone twice. If there is
   none, `email_signup` shows as "Left an email" and `booking_confirmed` as
   "Booked". Those two are only shown: rates and advice treat the step as not
   tracked. If a step was counted wrongly for a while, set **Correct from**
   there, and earlier days are left out of rates and advice.
2. **No personal data.** Never send an email, name, phone number, IP address or
   free text a user typed, in a parameter or in a page address.
3. **Signup means created.** With Firebase Auth, send it only when
   `getAdditionalUserInfo(result)?.isNewUser` is true.
4. **Paid is confirmed, and counted once.** Send `purchase` after the payment
   provider confirms it. Always include `transaction_id`: GA4 uses it to drop
   repeats when someone reloads the thank-you page.
5. **Leave your own testing out.** Do not start Analytics on `localhost`.

## Example (Firebase web SDK)

```js
import { getAnalytics, isSupported, logEvent } from "firebase/analytics";
import { getAdditionalUserInfo, signInWithPopup } from "firebase/auth";

const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const analytics = !local && (await isSupported()) ? getAnalytics(app) : null;
const track = (name, params) => analytics && logEvent(analytics, name, params);

const result = await signInWithPopup(auth, provider);
if (getAdditionalUserInfo(result)?.isNewUser) track("sign_up", { method: "google" });

// the first time this person gets real value: remember it on their profile
if (!profile.activatedAt) track("activate", { action: "first_export" });

track("purchase", { transaction_id: order.id, value: 19, currency: "USD", plan: "monthly" });
```

## Keeping the source right

After a payment page such as Stripe Checkout sends someone back, GA4 can credit
the visit to the payment page. In GA4, open **Admin → Data streams → your stream
→ Configure tag settings → List unwanted referrals** and add
`checkout.stripe.com`. Aerie's funnel uses the source that first brought each
person, so older data is not affected by this.

## How Aerie counts

- The funnel covers the last 28 complete days and counts **people**, not events.
- Steps are people who did each thing in that window, not a strict sequence.
- Visitors who look automated (one source and city with many one-off visits that
  last next to no time) stay in the totals but are left out of the rates.
- A step you started sending part way through the window says since when, and is
  left out of the drop-off until it has the full 28 days.
- A step with no event shows "not tracked", never zero. For signups, Aerie falls
  back to the number of new Firebase Auth accounts.
