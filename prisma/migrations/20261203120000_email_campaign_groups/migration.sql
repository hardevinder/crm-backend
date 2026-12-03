ALTER TABLE `email_campaigns` ADD COLUMN `institutionGroup` VARCHAR(16) NOT NULL DEFAULT 'SCHOOL';
CREATE INDEX `email_campaigns_institutionGroup_id_idx` ON `email_campaigns`(`institutionGroup`, `id`);
