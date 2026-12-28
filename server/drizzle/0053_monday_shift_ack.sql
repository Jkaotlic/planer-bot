CREATE TABLE `shift_ack_state` (
	`shift_id` integer NOT NULL,
	`employee_id` integer NOT NULL,
	`signature` text NOT NULL,
	`friday_sent_at` integer,
	`saturday_sent_at` integer,
	`last_sent_at` integer,
	`sent_count` integer DEFAULT 0 NOT NULL,
	`acknowledged_at` integer,
	`undeliverable_at` integer,
	PRIMARY KEY(`shift_id`, `employee_id`),
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shift_ack_state_employee` ON `shift_ack_state` (`employee_id`);