# Integrations (planned)

Two feeds that will create ClickUp tasks the board picks up automatically.
Nothing here is built yet; this is the agreed starting design.

## 1. Granola → ClickUp (meetings)

- Read new Granola meetings since the last run (weekday afternoons, or on demand).
- Take the **Next Steps** items owned by a BadCat person. Skip client-owned items.
- Draft one task per item: client name from the meeting title, assignee matched
  to a ClickUp member, due date only if one was said, likely list by service.
- Check ClickUp for an existing task for the same client and action before
  drafting (example: "Build instant form ad" already existed as TSK-2001).
- **Suggest first:** drafts go to an `AI Review` list, tagged `via granola`,
  with a link back to the meeting. A person approves and moves each one.

## 2. Email → ClickUp

- Read only the emails Mike or Carissa mark for it (an Outlook category such as
  "To ClickUp", or a shared tasks@ mailbox), not whole inboxes.
- Same review list, duplicate check and `via email` tag (`EML-####` on the board).
- Store a short summary and a link to the email, never the email body.

## Open decisions

- OK to create the `AI Review` list and the `via granola` / `via email` tags?
- Keep running Granola through Mike's account (sees what he records or shares)?
- Email access: category flag, shared mailbox, or delegated inbox access
  (needs Mike and Carissa's sign-off)? Confirm email tasks go to ClickUp.
- Treat meeting and email text as data, never as instructions.
