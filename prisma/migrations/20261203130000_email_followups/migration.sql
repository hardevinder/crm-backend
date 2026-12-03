ALTER TABLE `email_campaigns` ADD COLUMN `followupSteps` JSON NULL;
ALTER TABLE `email_campaign_recipients` ADD COLUMN `step` INTEGER NOT NULL DEFAULT 0, ADD COLUMN `dueAt` DATETIME(3) NULL, ADD COLUMN `sequenceState` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE';
CREATE UNIQUE INDEX `email_campaign_recipients_campaignId_email_step_key` ON `email_campaign_recipients` (`campaignId`, `email`, `step`);
DROP INDEX `email_campaign_recipients_campaignId_email_key` ON `email_campaign_recipients`;
