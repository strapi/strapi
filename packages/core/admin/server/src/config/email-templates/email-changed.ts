const subject = `The email address on your account was changed`;

// The html part escapes (`<%-`): the name is user-editable and the address is user-supplied.
const html = `<p>Hi <%- user.firstname %>,</p>

<p>The email address on your account was changed to <%- newEmail %> on <%- changedAt %>.</p>

<p>If you didn't make this change, contact your administrator.</p>`;

const text = `Hi <%= user.firstname %>,

The email address on your account was changed to <%= newEmail %> on <%= changedAt %>.

If you didn't make this change, contact your administrator.`;

export default { subject, text, html };
