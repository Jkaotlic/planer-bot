CREATE INDEX `checklist_item_checklist` ON `checklist_items` (`checklist_id`);--> statement-breakpoint
CREATE INDEX `food_menu_item_place` ON `food_menu_items` (`place_id`);--> statement-breakpoint
CREATE INDEX `food_order_recipient_employee` ON `food_order_recipients` (`employee_id`);--> statement-breakpoint
CREATE INDEX `handover_status` ON `handovers` (`status`);--> statement-breakpoint
CREATE INDEX `handover_shift` ON `handovers` (`shift_id`);--> statement-breakpoint
CREATE INDEX `handover_sick_entry` ON `handovers` (`sick_entry_id`);--> statement-breakpoint
CREATE INDEX `poll_recipient_employee` ON `poll_recipients` (`employee_id`);--> statement-breakpoint
CREATE INDEX `weekend_assignment_shift` ON `weekend_assignments` (`shift_id`);--> statement-breakpoint
CREATE INDEX `weekend_assignment_employee` ON `weekend_assignments` (`employee_id`);