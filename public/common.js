const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const rs = n => 'Rs ' + Number(n).toLocaleString('en-PK');
const authHeaders = () => {
  const token = localStorage.getItem('mama_access_token');
  return token ? { Authorization: 'Bearer ' + token } : {};
};
async function api(url, method = 'GET', body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: body && JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { alert(data.error || 'Something went wrong. Try again.'); throw new Error(data.error); }
  return data;
}
const fields = form => Object.fromEntries(new FormData(form));
