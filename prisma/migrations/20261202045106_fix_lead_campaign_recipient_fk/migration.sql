-- AddForeignKey
ALTER TABLE `lead_campaign_recipients` ADD CONSTRAINT `lead_campaign_recipients_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `lead_campaigns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
