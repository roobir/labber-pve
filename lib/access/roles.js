// Dashboard roles, lowest to highest. Each role can do everything the one below it can:
//   readonly  look at labs, topology and runs; open consoles and appliance GUIs
//   operator  build, power and delete labs, checkpoints, runbooks, the Store; add
//             operator and read-only users
//   admin     settings, templates, authentication, user roles and removing users
// Which /api route needs which role lives in lib/access/policy.js.
const ROLES = ['readonly', 'operator', 'admin'];
const LABELS = { readonly: 'read-only', operator: 'operator', admin: 'admin' };

function isRole(value) {
  return ROLES.includes(value);
}

function atLeast(role, minimum) {
  return isRole(role) && ROLES.indexOf(role) >= ROLES.indexOf(minimum);
}

// The roles a signed-in user may give to an account they create: operators
// can add their own level and below, never an admin.
function assignableBy(role) {
  if (role === 'admin') return ROLES.slice();
  if (role === 'operator') return ['readonly', 'operator'];
  return [];
}

module.exports = { ROLES, LABELS, isRole, atLeast, assignableBy };
