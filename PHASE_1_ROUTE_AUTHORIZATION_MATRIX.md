# Phase 1 Route Authorization Matrix

All protected routes require `Authorization: Bearer <accessToken>` validated by `authenticate` (`server/src/middleware/auth.js`), which verifies `HS256` signature, `User.isActive`, and active `UserSession` (`!isRevoked`, `expiresAt > now`, `roleAtIssue === user.role`, `manufacturerId === user.manufacturerId`).

| Endpoint | Method | Auth | Allowed Roles | Tenant Scope | Cross-Tenant / Unauth Response | Automated Test Coverage |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `/api/health` | `GET` | Public | Any | None | `403` on disallowed CORS origin | `authentication-security.test.js` |
| `/api/auth/register` | `POST` | Public | Any (creates `manufacturer_admin`) | New tenant | `400` weak/long password, `409` duplicate email | `authentication-security.test.js`, `multi-tenant.test.js` |
| `/api/auth/login` | `POST` | Public | Any active user | User's tenant | `401` invalid creds / inactive user | `authentication-security.test.js`, `multi-tenant.test.js` |
| `/api/auth/refresh` | `POST` | Cookie + CSRF | Active session | Session's tenant | `401` missing/revoked/reused, `403` bad CSRF | `authentication-security.test.js` |
| `/api/auth/logout` | `POST` | Cookie/Bearer | Any | Session | `403` bad CSRF (cookie-only) | `authentication-security.test.js` |
| `/api/auth/change-password` | `POST` | Bearer | Authenticated user | Self (`req.user.id`) | `401` wrong current password, `400` weak new password | Implemented & verified |
| `/api/auth/me` | `GET` | Bearer | Authenticated user | Self (`req.user`) | `401` revoked/disabled/role-changed | `authentication-security.test.js` |
| `/api/dashboard` | `GET` | Bearer | Any authenticated | `manufacturerId` | `401` unauthenticated; empty KPIs for other tenant | `multi-tenant.test.js` |
| `/api/raw-materials`, `/:id`, `/:id/history`, `/:id/impact-preview`, `/categories` | `GET` | Bearer | Any authenticated | `manufacturerId` | `404` on other tenant's `id`; `400` on invalid `id` | `multi-tenant.test.js`, `financial-validation.test.js` |
| `/api/raw-materials` | `POST` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `401` unauth, `400` invalid price | `multi-tenant.test.js`, `financial-validation.test.js` |
| `/api/raw-materials/:id`, `/:id/price` | `PUT` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `404` on other tenant's `id` | `multi-tenant.test.js`, `propagation-concurrency.test.js` |
| `/api/raw-materials/:id` | `DELETE` | Bearer | `manufacturer_admin`, `super_admin` | `manufacturerId` | `403` for `manufacturer`, `404` other tenant | `multi-tenant.test.js` |
| `/api/components`, `/:id` | `GET` | Bearer | Any authenticated | `manufacturerId` | `404` on other tenant's `id` | `multi-tenant.test.js` |
| `/api/components`, `/:id/duplicate` | `POST` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `403` if referencing other tenant's `rawMaterialId` | `multi-tenant.test.js` |
| `/api/components/:id` | `PUT` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `404` on other tenant's `id`, `403` cross-tenant material | `multi-tenant.test.js` |
| `/api/components/:id` | `DELETE` | Bearer | `manufacturer_admin`, `super_admin` | `manufacturerId` | `403` for `manufacturer`, `404` other tenant | `multi-tenant.test.js` |
| `/api/products`, `/:id`, `/:id/cost`, `/comparison`, `/categories` | `GET` | Bearer | Any authenticated | `manufacturerId` | `404` on other tenant's `id` | `multi-tenant.test.js` |
| `/api/products`, `/:id/duplicate` | `POST` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `403` cross-tenant `componentId`, `400` bad packaging | `packaging-hierarchy.test.js` |
| `/api/products/:id` | `PUT` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `404` other tenant, `403` cross-tenant `componentId` | `packaging-hierarchy.test.js` |
| `/api/products/:id` | `DELETE` | Bearer | `manufacturer_admin`, `super_admin` | `manufacturerId` | `403` for `manufacturer`, `404` other tenant | `multi-tenant.test.js`, `historical-sales.test.js` |
| `/api/clients`, `/:id`, `/profit-analysis` | `GET` | Bearer | Any authenticated | `manufacturerId` | `404` on other tenant's `id` | `multi-tenant.test.js` |
| `/api/clients`, `/:id` | `POST`/`PUT` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `404` on other tenant's `id` | `multi-tenant.test.js` |
| `/api/clients/:id` | `DELETE` | Bearer | `manufacturer_admin`, `super_admin` | `manufacturerId` | `403` for `manufacturer`, `404` other tenant | `historical-sales.test.js` |
| `/api/client-prices` | `GET` | Bearer | Any authenticated | `manufacturerId` | Empty `[]` for other tenant's `clientId` | `multi-tenant.test.js` |
| `/api/client-prices` | `POST` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `404` if `clientId` or `productId` belongs to other tenant | `multi-tenant.test.js`, `historical-sales.test.js` |
| `/api/client-prices/:id` | `DELETE` | Bearer | `manufacturer_admin`, `super_admin` | `manufacturerId` | `404` on other tenant's `id` | `multi-tenant.test.js` |
| `/api/sales`, `/analytics` | `GET` | Bearer | Any authenticated | `manufacturerId` | `401` unauthenticated; scoped to tenant | `multi-tenant.test.js` |
| `/api/sales` | `POST` | Bearer | `manufacturer`, `manufacturer_admin`, `super_admin` | `manufacturerId` | `404` cross-tenant `clientId`/`productId`, `400` bad backdate | `multi-tenant.test.js`, `historical-sales.test.js` |
| `/api/what-if/simulate`, `/scenarios` | `GET`/`POST`/`DELETE` | Bearer | Any authenticated | `manufacturerId` | `404` on other tenant's `productId` / `scenarioId` | `whatIfController.js` |
| `/api/reports/product-cost`, `/material-impact`, `/client-profit` | `GET` | Bearer | Any authenticated | `manufacturerId` | `401` unauth; CSV injection escaped | `reportsController.js` |
| `/api/settings` | `GET` | Bearer | Any authenticated | `tenant:<id>:<key>` + global defaults | Isolated per tenant | `multi-tenant.test.js` |
| `/api/settings` | `PUT` | Bearer | `manufacturer_admin`, `super_admin` | `tenant:<id>:<key>` | `403` for `manufacturer`; cannot affect other tenants | `multi-tenant.test.js` |
| `/api/settings/users` | `GET`/`POST` | Bearer | `manufacturer_admin`, `super_admin` | `manufacturerId` (all for `super_admin`) | `403` for `manufacturer`; `400` on `super_admin` escalation | `multi-tenant.test.js` |
| `/api/settings/audit-logs` | `GET` | Bearer | `manufacturer_admin`, `super_admin` | `manufacturerId` (all for `super_admin`) | `403` for `manufacturer`; scoped to tenant | `multi-tenant.test.js` |
