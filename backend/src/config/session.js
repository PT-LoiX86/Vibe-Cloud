import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { env } from "./env.js";

const PgSession = connectPgSimple(session);

export const SESSION_COOKIE_NAME = "vibe_cloud.sid";

export const sessionMiddleware = session({
  store: new PgSession({
    conString: env.databaseUrl,
    tableName: "user_sessions",
    createTableIfMissing: true,
  }),
  name: SESSION_COOKIE_NAME,
  secret: env.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: env.cookieSecure,
    maxAge: 1000 * 60 * 60 * 12,
  },
});
