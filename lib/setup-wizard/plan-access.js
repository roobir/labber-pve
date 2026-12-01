// Pure helpers the setup wizard's checks (plan-checks.js) and plan (plan.js)
// share about labber's Proxmox account when it already exists:
//
// - broadGrants: grants on `/` held by the account or one of its tokens. They
//   propagate to every path and an unseparated token inherits them, so with
//   such a grant in place labber would not be limited to the wizard's roles.
// - tokenPlan: which name the new API token gets and which old tokens are
//   deleted afterwards. A token secret can't be read back, so an existing
//   token is never reused. The new one gets a free name (labber, labber-2, ...)
//   and the old one is deleted only after the new one has been verified and
//   saved, so a failed run leaves labber's working connection alone.

function broadGrants(env, userid) {
  return env.acls.filter((acl) => acl.path === '/' && (acl.ugid === userid || acl.ugid.startsWith(`${userid}!`)));
}

// ctx.configuredTokenId: the token labber uses today on this same Proxmox
// host (empty when the wizard points at another host). It is retired too, so
// a re-run with the default name does not leave the previous token behind.
function tokenPlan(env, answers, ctx, userid) {
  const user = env.users[userid];
  const existing = user ? user.tokens : [];
  let name = answers.tokenName;
  for (let n = 2; existing.includes(name); n++) name = `${answers.tokenName}-${n}`;
  const prefix = `${userid}!`;
  const configured = ctx.configuredTokenId && ctx.configuredTokenId.startsWith(prefix) ? ctx.configuredTokenId.slice(prefix.length) : null;
  const retire = [answers.tokenName, configured].filter((t, i, all) => t && existing.includes(t) && all.indexOf(t) === i);
  return { name, tokenId: `${userid}!${name}`, retire };
}

module.exports = { broadGrants, tokenPlan };
