"""Test helper: confirm the signed-in test user's email the way the emailed link does.

Builds the same token the server signs (needs the server's JWT_SECRET) and posts it to
/auth/verify-email. `client` is a script's Client with .call(method, path, body).
"""
import hashlib, hmac, os, time


def verify_email(client):
    s, me = client.call("GET", "/auth/me")
    assert s == 200, f"verify_email: not signed in ({s})"
    if me.get("emailVerified"):
        return me
    secret = os.environ.get("JWT_SECRET", "local-dev-secret-0123456789abcdef").encode()
    exp = str(int(time.time()) + 3600)
    mac = hmac.new(secret, f"verify-email|{me['id']}|{me['email']}|{exp}".encode(), hashlib.sha256).hexdigest()[:32]
    s, d = client.call("POST", "/auth/verify-email", {"token": f"{me['id']}.{exp}.{mac}"})
    assert s == 200, f"verify_email failed ({s}) {d}; is JWT_SECRET the server's?"
    return client.call("GET", "/auth/me")[1]
