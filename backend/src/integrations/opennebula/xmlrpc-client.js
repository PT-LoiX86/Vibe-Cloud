import crypto from "node:crypto";
import xmlrpc from "xmlrpc";
import { env } from "../../config/env.js";

const url = new URL(env.oneXmlrpcUrl);
const isHttps = url.protocol === "https:";
const clientOptions = {
  host: url.hostname,
  port: Number(url.port || (isHttps ? 443 : 2633)),
  path: url.pathname || "/RPC2",
};
const client = isHttps
  ? xmlrpc.createSecureClient(clientOptions)
  : xmlrpc.createClient(clientOptions);

export function buildServerCipherSession(
  targetUser = env.oneServerUser,
  ttlSeconds = 300,
) {
  if (!env.oneServerSecret) {
    throw new Error("OPENNEBULA_SERVER_AUTH_SECRET is not configured");
  }

  const sha256Hex = crypto
    .createHash("sha256")
    .update(env.oneServerSecret.trim())
    .digest("hex");
  const key = Buffer.from(sha256Hex.slice(0, 32), "utf8");
  const iv = key.subarray(0, 16);

  const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${env.oneServerUser}:${targetUser}:${expires}`;

  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(payload, "utf8"),
    cipher.final(),
  ]).toString("base64");

  return `${env.oneServerUser}:${targetUser}:${encrypted}`;
}

export function callOne(method, params = [], targetUser = env.oneServerUser) {
  let session;
  try {
    session = buildServerCipherSession(targetUser);
  } catch (err) {
    return Promise.reject(err);
  }

  return new Promise((resolve, reject) => {
    client.methodCall(method, [session, ...params], (err, value) => {
      if (err) {
        const transportErr = new Error(
          `XML-RPC transport error (${method}): ${err.message}`,
        );
        transportErr.oneMethod = method;
        transportErr.faultCode = err.faultCode ?? null;
        transportErr.faultString = err.faultString ?? err.message;
        transportErr.rawDetails = JSON.stringify(
          {
            method,
            targetUser,
            faultCode: err.faultCode ?? null,
            faultString: err.faultString ?? null,
            message: err.message,
          },
          null,
          2,
        );
        return reject(transportErr);
      }

      if (!Array.isArray(value)) {
        return reject(
          new Error(`Unexpected XML-RPC response format for ${method}`),
        );
      }

      const [success, payload, errorCode] = value;
      if (!success) {
        const oneErr = new Error(
          `OpenNebula API error (${method}) [${errorCode}]: ${payload}`,
        );
        oneErr.oneMethod = method;
        oneErr.oneErrorCode = errorCode;
        oneErr.rawDetails = JSON.stringify(
          {
            method,
            targetUser,
            oneErrorCode: errorCode,
            payload,
          },
          null,
          2,
        );
        return reject(oneErr);
      }

      resolve(payload);
    });
  });
}
