ALTER TABLE `proposals`
  ADD COLUMN `overview` TEXT NULL,
  ADD COLUMN `terms` TEXT NULL,
  ADD COLUMN `templateHtml` MEDIUMTEXT NULL,
  ADD COLUMN `pricingItems` JSON NULL,
  ADD COLUMN `milestones` JSON NULL;
