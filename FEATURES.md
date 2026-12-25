# Child Panel v2 — Features

Upgrade of the DertoWeb Child Panel (Minecraft server store). Original stack and behaviour are preserved: Node.js 22 + Express + SQLite, Main Panel HMAC/UPI flow, Minecraft plugin delivery queue with confirm/success tokens, Discord OAuth, customer 2FA, wallet ledger. All original tests still pass, plus new v2 tests (222 total).

## Bangladesh payments (new)
1. **Manual mobile banking** — bKash, Nagad, Rocket, Upay. Customer sends money to the store number, submits sender number + TrxID in Account → Wallet; admin approves/rejects under Admin → BD deposits. Wallet credited exactly once on approval (same ledger path as UPI). Duplicate TrxID blocked; max 3 open BD deposits per customer; BD min/max configurable.
2. **SSLCommerz hosted gateway (optional)** — store ID/password in Admin → Payments; server-side signature verification (`verify_sign`) and amount check before crediting; success/fail/cancel/IPN callbacks. *Before production: confirm callback URLs and sandbox/live endpoints against current SSLCommerz documentation.*
3. **Store currency switch** — INR (₹) ↔ BDT (৳) site-wide display label; amounts remain integer minor units server-side.

## Storefront
4. Discount pricing with compare-at (strikethrough) price and % off badge
5. Stock limits per product (sold-out guard at purchase)
6. Product ratings summary + written reviews (verified buyers only, editable)
7. Wishlist (heart toggle, persisted per customer)
8. Announcements banner (info/warn/success, scheduled by sort)
9. Editable footer pages: /terms, /privacy, /refund, /faq (Admin → Pages)
10. Coupon apply at checkout with live quote (discount shown before paying)

## Commerce
11. Coupons — percent or flat, min-order, max-discount cap, total/per-customer limits, active window; redemption recorded, cannot be double-spent
12. Gift cards — admin creates code (shown once, only hash stored), customer redeems into wallet exactly once
13. Sold counter + total-spent tracking per customer

## Support & admin
14. Support tickets — customer opens/replies from Account → Support (optional order link, categories); admin replies/sets status (OPEN/IN_PROGRESS/WAITING_CUSTOMER/RESOLVED/CLOSED)
15. Admin dashboard stats: BD deposits awaiting review, open tickets
16. Admin sections: BD deposits, Coupons, Gift cards, Support tickets, Announcements, Pages; BD/currency settings in Payments; stock + compare-at fields in product form
17. Customer account: BD deposit panel, gift-card redeem, support tab, star-rating review widget in order detail

## Data / migration
18. Automatic SQLite migration (v3): new columns + tables (coupons, reviews, wishlist, gift_cards, tickets, announcements, pages_content, email_queue); deposits table rebuilt to allow PENDING_REVIEW/REJECTED without losing existing deposits.

## Tests
`npm test` runs the full end-to-end suite against mock Main Panel/Discord: original 187 checks + v2 checks for BD approve/reject/no-double-credit, coupon quote/purchase, gift-card single redeem, verified reviews, tickets round-trip, announcements/pages, wishlist, stock guard, and ledger balancing. Latest result: **222 passed, 0 failed**.
