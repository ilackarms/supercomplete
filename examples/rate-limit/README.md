# Example: limit how fast a client can send

Two small programs and a pair session. `gateway/` receives messages. `agent/` sends them. The change needs both: the gateway must refuse a client that sends too fast, and the agent must wait and try again.

`session.json` names the title and the two repositories. The programs need Node.js 20 or later and no installation. Many tests fail until the change is written.

Do not write the change here. `extension/scripts/try.sh open` makes a copy in a temporary folder and tells your chat how to open it. A real session folder stays outside all repositories. This one is here because it is an example.
