# API Profile Endpoints Documentation

This document provides detailed information about the profile-related API endpoints available in Auto Author, their parameters, responses, and usage examples.

## Related Documentation

- [Profile Management Guide](../user-guide/profile-management.md) - Comprehensive guide for profile features
- [Authentication User Guide](../user-guide/auth.md) - Sign-in, sessions and auth error messages
- [Session Management](../development/session-management.md) - How sessions and cookies are configured

## Base URL

Staging:

```
https://api.dev.autoauthor.app/api/v1
```

For local development:

```
http://localhost:8000/api/v1
```

The profile routes are under `/users`.

## Authentication

Every endpoint in this document requires a signed-in user. The API authenticates the better-auth session cookie (`better-auth.session_token`, or `__Secure-better-auth.session_token` over HTTPS) that the sign-in flow sets; there is no separate bearer token. Browser clients send the cookie automatically on same-site requests.

An unauthenticated request is answered `401` (for example `Not authenticated. Please sign in.`); an account with an unverified email address gets `403`; and `503` with a `Retry-After` header means the session could not be checked and should be retried. The full list of messages is in the [Authentication User Guide](../user-guide/auth.md#api-authentication-errors). In the browser, the frontend signs the user out and redirects to sign-in on any `401`.

## Rate Limiting

Profile endpoints implement rate limiting to prevent abuse:
- `/users/me` (GET): 20 requests per minute
- `/users/me` (PATCH): 5 requests per minute
- `/users/me` (DELETE): 3 requests per 5 minutes
- `/users/me/export/token` (POST): 10 requests per hour

Only a refused request carries rate limit headers. It is answered `429` with `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.

---

## Endpoints

### Get Current User Profile

Retrieves the authenticated user's profile information.

**Endpoint**: `GET /users/me`

**Authentication**: Required

**Parameters**: None

**Response Format**:
```json
{
  "id": "6457922acf1d345678abcdef",
  "auth_id": "Xf3kq9TzR2bLw8NmPa1cVy7D",
  "email": "user@example.com",
  "first_name": "Jane", 
  "last_name": "Doe",
  "display_name": "Jane Doe",
  "avatar_url": "https://example.com/avatars/jane.jpg",
  "bio": "Author and technology enthusiast",
  "role": "user",
  "created_at": "2025-05-01T12:00:00Z",
  "updated_at": "2025-05-17T12:00:00Z",
  "plan": "free",
  "stripe_customer_id": null,
  "stripe_subscription_id": null,
  "stripe_subscription_status": null,
  "pro_ends_at": null,
  "preferences": {
    "theme": "dark",
    "email_notifications": true,
    "marketing_emails": false
  }
}
```

**Status Codes**:
- `200 OK`: Profile retrieved successfully
- `401 Unauthorized`: No valid session cookie
- `500 Internal Server Error`: Server-side error

**Example Request**:
```bash
curl -X GET "http://localhost:8000/api/v1/users/me" \
  -b "better-auth.session_token=<session cookie value>"
```

---

### Update User Profile

Updates the authenticated user's profile information.

**Endpoint**: `PATCH /users/me`

**Authentication**: Required

**Request Body**:
```json
{
  "first_name": "Jane",
  "last_name": "Smith",
  "bio": "Updated professional bio",
  "preferences": {
    "theme": "light",
    "email_notifications": false,
    "marketing_emails": true
  }
}
```

All fields are optional. Only include fields you want to update.

`avatar_url` is not writable here (#797): sending it returns `422`. It is
written only by `POST /users/me/avatar`.

**Response Format**: Same as GET /users/me (returns updated user object)

**Status Codes**:
- `200 OK`: Profile updated successfully
- `401 Unauthorized`: No valid session cookie
- `404 Not Found`: No profile for this account
- `422 Unprocessable Content`: A field failed validation, or an unknown field was sent
- `429 Too Many Requests`: Rate limit exceeded
- `500 Internal Server Error`: Server-side error
- `504 Gateway Timeout`: The database did not answer in time

**Example Request**:
```bash
curl -X PATCH "http://localhost:8000/api/v1/users/me" \
  -b "better-auth.session_token=<session cookie value>" \
  -H "Content-Type: application/json" \
  -d '{
    "bio": "Updated professional bio",
    "preferences": {
      "theme": "light"
    }
  }'
```

---

### Export Account Data

The download takes two requests (#966), so a refusal reaches the page as JSON
it can show instead of replacing it:

1. `POST /users/me/export/token` returns `{"token": "..."}`: a single-use token
   for the session's own account, valid for 60 seconds. This is the rate-limited
   request (10 per hour); a refusal is the usual `429` with `Retry-After`.
2. `GET /users/me/export?token=...` with the same session cookie returns the
   account's data as one JSON document, sent as an attachment
   (`auto-author-data.json`) (#790). Redeeming the token uses it up. An
   unknown, used or expired token is answered `410`, another account's token
   `403`, both with a JSON `detail`; a missing token is `422` and no session
   `401`. Each export writes one `account_export` audit row, before any data is
   sent.

It takes no id: every query is scoped to the session's own account.

| Key | Holds |
|---|---|
| `exported_at` | when the export was built |
| `profile` | `email`, `first_name`, `last_name`, `display_name`, `bio`, `avatar_url`, `preferences`, `plan`, `stripe_subscription_status`, `created_at`, `updated_at`, `terms_version`, `terms_accepted_at`, each only if the account has it |
| `books` | every book the account owns, as stored, with chapter content |
| `questions`, `question_responses`, `question_ratings` | every row that carries the account's id |

Ids are strings and dates are ISO 8601 in UTC. The response is sent with
`Cache-Control: no-store`. A book's `collaborators` list is left out, because it
would name other accounts. Not included: the audit log, chapter
access log and usage counters, uploaded image files (their URLs are), and
anything better-auth or the payment processor holds (password hash, sessions,
two-factor secrets, payment records). The document is streamed, one stored
document at a time from cursors read ten at a time, so the server holds about
ten books however large the library is. The response has no `Content-Length`;
a database failure part way through ends it early, and the browser reports the
download as failed.

---

### Delete User Account

Deactivates the authenticated user's account. All owned content — books and their
questions, responses, ratings, and chapter access logs — is permanently
cascade-deleted (issue #179). The better-auth identity (user, credential
accounts, sessions, 2FA secret) is removed (#763), so the account cannot sign
in and the same email can sign up again as a new, unconnected account. The
uploaded avatar and every book's cover and thumbnail file are deleted as well
(#785); a storage failure there is logged and does not fail the request. If the
content cascade fails, the request returns 500 and the account stays active
(its subscription is already cancelled) so it can be retried.

There is one document per person, in the `users` collection (#1263):
better-auth creates it at sign-up and the backend keeps its profile fields on
it. Deletion first marks it with `deleted_at`, so every session is refused at
once, then writes a record to the `deleted_users` collection (#954), and then
deletes the books, files, usage counters, sessions, accounts, 2FA and
verification rows, and finally the `users` document itself:

| Field | Holds |
|---|---|
| `auth_id` | the account id |
| `deleted_at` | when the account was deleted |
| `purge_at` | `deleted_at` plus 548 days (18 months) |
| `retained` | `email`, `first_name`, `last_name`, `display_name`, `created_at`, `plan`, `stripe_customer_id`, `cancelled_subscription` (`id`, `plan`, `status` of the subscription that account deletion cancelled), and `terms_version` and `terms_accepted_at` (#960), each only if the account had a value for it (a field that is missing or null is left out) |

Nothing else survives: no bio, avatar URL, preferences or book list. The record
is in its own collection, so the same email can sign up again at once.

The backend deletes a record whose `purge_at` has passed. It checks at startup
and once a day. An admin erases one earlier with `DELETE /users/{auth_id}`: on
an active account that call deletes it, and on a deleted one it erases the
record (404 once it is erased). This is how support honours a request for
earlier erasure.

**Endpoint**: `DELETE /users/me`

**Authentication**: Required

**Parameters**: None

**Response Format**:
```json
{
  "message": "Account deactivated"
}
```

**Status Codes**:
- `200 OK`: Account deactivated
- `401 Unauthorized`: No valid session cookie
- `404 Not Found`: User not found or already deleted
- `429 Too Many Requests`: Rate limit exceeded
- `500 Internal Server Error`: Content cascade failed — account left active, retry
- `502 Bad Gateway`: The subscription could not be cancelled — nothing was deleted, retry

**Example Request**:
```bash
curl -X DELETE "http://localhost:8000/api/v1/users/me" \
  -b "better-auth.session_token=<session cookie value>"
```

> ⚠️ **Warning**: This operation is irreversible. All books and related content are permanently deleted, and a deactivated account cannot be reactivated.

---

### Administrator Endpoints

The following endpoints are available only to users with administrator permissions:

#### Get All Users

**Endpoint**: `GET /users/admin/users`

**Authentication**: Required (admin only)

**Response**: Array of user objects (same format as GET /users/me)

**Example Request**:
```bash
curl -X GET "http://localhost:8000/api/v1/users/admin/users" \
  -b "better-auth.session_token=<session cookie value>"
```

#### Deactivate or Erase Any User

Deletes an active account exactly as `DELETE /users/me` does. For an admin, the
same call on an account that is already deleted erases its `deleted_users`
record down to the account id and deletion date (#954).

**Endpoint**: `DELETE /users/{auth_id}`

If a deletion stopped part way (the `users` document is still there, marked `deleted_at`), the first call only finishes it and keeps the retained record; a second call then erases it (#956). The daily purge loop finishes such deletions on its own as well.

**Authentication**: Required (admin, or the user's own id)

**Path Parameters**:
- `auth_id`: The better-auth user ID

**Status Codes**:
- `204 No Content`: Account deactivated, or a deactivated account erased
- `401 Unauthorized`: No valid session cookie
- `403 Forbidden`: Insufficient permissions
- `404 Not Found`: User not found or already erased
- `502 Bad Gateway`: The subscription could not be cancelled — nothing was deleted, retry
- `504 Gateway Timeout`: An unexpected error while deleting ("Error deleting user")

**Example Request**:
```bash
curl -X DELETE "http://localhost:8000/api/v1/users/Xf3kq9TzR2bLw8NmPa1cVy7D" \
  -b "better-auth.session_token=<session cookie value>"
```

---

## Security Measures

The profile API incorporates several security features:

1. **Input Sanitization**: string fields in a profile update are sanitized before they are stored
2. **Rate Limiting**: each endpoint has the limits listed above
3. **Role-Based Access**: the admin endpoints require the `admin` role, and `DELETE /users/{auth_id}` allows only an admin or the account's own id

## Error Handling

All endpoints return standardized error responses:

```json
{
  "detail": "Error message describing the issue"
}
```

Common error scenarios:
- Invalid input format
- Insufficient permissions
- Rate limit exceeded
- Server-side processing errors
- Resource not found

---

*For help with the API, email support@autoauthor.app*
