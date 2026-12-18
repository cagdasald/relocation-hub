CREATE TABLE `meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `countries` ADD `region` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `countries` ADD `tags` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `countries` ADD `created_by` integer REFERENCES users(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `user_countries` ADD `tracked` integer DEFAULT true NOT NULL;--> statement-breakpoint
-- Until now every user saw every country, so existing users keep following all of them.
INSERT OR IGNORE INTO `user_countries` (`user_id`, `country_id`) SELECT `users`.`id`, `countries`.`id` FROM `users` CROSS JOIN `countries`;
