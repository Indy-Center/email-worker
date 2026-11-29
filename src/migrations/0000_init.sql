-- Recipients, refreshed from the VATUSA facility roster
CREATE TABLE `members` (
	`cid` text PRIMARY KEY NOT NULL,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`email` text,
	`rating` text NOT NULL,
	`membership` text NOT NULL,
	`broadcast_opted_in` integer NOT NULL DEFAULT 0,
	`active` integer NOT NULL DEFAULT 1,
	-- Set by the unsubscribe link; roster syncs never clear it
	`unsubscribed_at` integer,
	`updated_at` integer NOT NULL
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
	`email` text NOT NULL,
	`status` text NOT NULL,
	`provider_id` text,
	`error` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY (`broadcast_id`, `cid`)
);

CREATE TABLE `sync_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
