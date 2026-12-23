import assert from "node:assert/strict";

export const verifierAdminEnv = {
  PAPERFORGE_ADMIN_EMAIL: "compiled-verifier@example.test",
  PAPERFORGE_ADMIN_PASSWORD: "Synthetic-Verifier-Password-Only!",
};

export async function signInVerifier(request, origin) {
  const response = await request(origin + "/api/v1/auth/login", {
    method: "POST",
    headers: {
      Host: new URL(origin).host,
      Origin: origin,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: verifierAdminEnv.PAPERFORGE_ADMIN_EMAIL,
      password: verifierAdminEnv.PAPERFORGE_ADMIN_PASSWORD,
    }),
  });
  assert.equal(response.status, 200, "The compiled verifier must sign in");
  await response.json();
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie?.startsWith("pf_session="), "Login must issue a session cookie");
  return (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Cookie", cookie);
    return request(url, { ...init, headers });
  };
}
