CREATE TABLE "nativeAppKey" (
	"id" text PRIMARY KEY NOT NULL,
	"keyId" text NOT NULL,
	"publicKey" text NOT NULL,
	"counter" bigint NOT NULL,
	"environment" text NOT NULL,
	"createdAt" text NOT NULL,
	CONSTRAINT "nativeAppKey_keyId_unique" UNIQUE("keyId")
);
