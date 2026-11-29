-- Members who used an unsubscribe link. Recipients themselves come from community-website at send
-- time; nothing else about them is stored here.
CREATE TABLE `unsubscribes` (
	`cid` text PRIMARY KEY NOT NULL,
	`unsubscribed_at` integer NOT NULL
);

CREATE TABLE `broadcasts` (
	`id` text PRIMARY KEY NOT NULL,
	`subject` text NOT NULL,
	`html` text NOT NULL,
	`text` text,
	`audience` text NOT NULL,
	`requested_by` text,
	`recipient_count` integer NOT NULL,
	`created_at` integer NOT NULL
);

-- One row per (broadcast, recipient) so retried queue messages never double-send
CREATE TABLE `deliveries` (
	`broadcast_id` text NOT NULL,
	`cid` text NOT NULL,
	`status` text NOT NULL,
	`provider_id` text,
	`error` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY (`broadcast_id`, `cid`)
);
