CREATE TABLE conversations (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, tenant TEXT NOT NULL,
  ndr TEXT NOT NULL, awb TEXT NOT NULL, brand TEXT NOT NULL, reason TEXT NOT NULL,
  lang TEXT NOT NULL, city TEXT NOT NULL, customer_hash TEXT NOT NULL,
  encrypted_key TEXT NOT NULL, status TEXT NOT NULL, draft TEXT NOT NULL DEFAULT '',
  phase TEXT NOT NULL DEFAULT 'collect', action TEXT, created REAL NOT NULL,
  updated REAL NOT NULL, resolved REAL, reminder INTEGER NOT NULL DEFAULT 0,
  replies INTEGER NOT NULL DEFAULT 0, takeover INTEGER NOT NULL DEFAULT 0,
  lock_id TEXT, lock_until REAL NOT NULL DEFAULT 0,
  UNIQUE(scope,tenant,ndr)
);
--> statement-breakpoint
CREATE INDEX conversations_scope_updated ON conversations(scope,updated DESC);
--> statement-breakpoint
CREATE INDEX conversations_customer ON conversations(tenant,customer_hash);
--> statement-breakpoint
CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, at REAL NOT NULL);
--> statement-breakpoint
CREATE INDEX messages_conversation ON messages(conversation,seq);
--> statement-breakpoint
CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, at REAL NOT NULL);
--> statement-breakpoint
CREATE INDEX events_conversation ON events(conversation,seq);
--> statement-breakpoint
CREATE TABLE operations (id TEXT PRIMARY KEY, conversation TEXT NOT NULL, action TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, at REAL NOT NULL);
--> statement-breakpoint
CREATE TABLE optouts (tenant TEXT NOT NULL, customer_hash TEXT NOT NULL, PRIMARY KEY(tenant,customer_hash));
--> statement-breakpoint
CREATE TABLE rate_calls (id TEXT PRIMARY KEY, tenant TEXT NOT NULL, at REAL NOT NULL);
--> statement-breakpoint
CREATE INDEX rate_calls_tenant ON rate_calls(tenant,at);
--> statement-breakpoint
CREATE TABLE polling (scope TEXT PRIMARY KEY, page INTEGER NOT NULL DEFAULT 1, last_sync REAL, error TEXT, imported INTEGER DEFAULT 0, running_until REAL NOT NULL DEFAULT 0);
