ALTER TABLE `email_campaigns` ADD COLUMN `status` VARCHAR(191) NOT NULL DEFAULT 'DRAFT', ADD COLUMN `startAt` DATETIME(3) NULL, ADD COLUMN `nextAt` DATETIME(3) NULL, ADD COLUMN `dailyLimit` INTEGER NOT NULL DEFAULT 10, ADD COLUMN `intervalMinutes` INTEGER NOT NULL DEFAULT 10;
ALTER TABLE `email_campaign_recipients` ADD COLUMN `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING', ADD COLUMN `attemptedAt` DATETIME(3) NULL, ADD COLUMN `acceptedAt` DATETIME(3) NULL, ADD COLUMN `unsubscribeToken` VARCHAR(64) NULL;
CREATE UNIQUE INDEX `email_campaign_recipients_unsubscribeToken_key` ON `email_campaign_recipients`(`unsubscribeToken`);
CREATE INDEX `email_campaign_recipients_campaignId_status_idx` ON `email_campaign_recipients`(`campaignId`, `status`);
