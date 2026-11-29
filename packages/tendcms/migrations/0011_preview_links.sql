ALTER TABLE `tokens` ADD `entry_id` text REFERENCES entries(id) ON DELETE CASCADE;--> statement-breakpoint
CREATE INDEX `tokens_by_entry` ON `tokens` (`entry_id`);