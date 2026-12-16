# notification-service

Microservice of the pizza delivery backend that sends the emails. It consumes the events the API
publishes to the RabbitMQ queue `notifications` (`user.registered`, `user.deleted`,
`system.critical-error`), renders the email, applies the critical-alert throttling and sends it
through every registered channel (email via SMTP today). It has no HTTP port.

- Ack only after the message was handled (sent, or a deliberately throttled alert).
- A failed send is retried after 1, 2 and 4 s, then dead-lettered to `notifications.dlq`
  (messages expire after 7 days, at most 10 000). Invalid messages go there at once.
- The event contract is `src/contracts/notification-events.ts`, a copy of the API's
  `src/modules/notifications/notification-events.ts`. Keep both identical.

See the main [README](../README.md) for the design notes and the docker compose setup.

```bash
npm install
cp .env.example .env     # RABBITMQ_URL, MAIL_HOST, MAIL_PORT, MAIL_FROM, ADMIN_ALERT_EMAIL
npm run start:dev        # needs RabbitMQ and an SMTP server (docker compose up -d rabbitmq mailpit)
npm test                 # Vitest
npm run lint
npm run build            # dist/, started with npm start
```
