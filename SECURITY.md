# Security policy

**Report a vulnerability privately**, not in a public issue: choose **Security > Report a vulnerability** on GitHub. Include the
version (Settings > About), the steps and the impact. Expect a first answer within a week.

Only the latest release gets fixes.

labber-pve is a lab tool for an internal network. It holds credentials for Proxmox VE and for the devices in your labs, so
keep it, and its `/labs` volume, away from the internet.

## Please report

- Doing something without signing in, or something that the role (read-only, operator, admin) does not allow
- Reading a stored secret in a place that should hide it, such as logs, run history, the activity log or an export
- Making another person's browser change something in labber
- Stopping labber with a request or a message

## Known, and on purpose

- Secrets in `/labs` are not encrypted; their files are readable only by labber's own user
- Lab devices use certificates that they made themselves, so labber does not verify those
- The proxy for the web pages of devices (`web rp`) has no sign-in of its own. It is off until you set its domain

The full list is under [Security model](README.md#security-model-read-before-exposing-this-to-a-network) in the README.
