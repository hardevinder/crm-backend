ALTER TABLE `email_campaign_recipients`
  ADD COLUMN `replyReference` VARCHAR(32) NULL,
  ADD COLUMN `replyMailbox` VARCHAR(191) NULL,
  ADD COLUMN `replyDetectedAt` DATETIME(3) NULL;
CREATE UNIQUE INDEX `email_campaign_recipients_replyReference_key` ON `email_campaign_recipients` (`replyReference`);
