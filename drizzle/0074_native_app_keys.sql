CREATE TABLE `nativeAppKey` (
	`id` text PRIMARY KEY NOT NULL,
	`keyId` text NOT NULL,
	`publicKey` text NOT NULL,
	`counter` integer NOT NULL,
	`environment` text NOT NULL,
	`createdAt` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `nativeAppKey_keyId_unique` ON `nativeAppKey` (`keyId`);