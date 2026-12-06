-- Preserve all existing enquiry IDs and assign a permanent public reference.
ALTER TABLE `website_enquiries` ADD COLUMN `publicReference` VARCHAR(32) NULL;
UPDATE `website_enquiries`
SET `publicReference` = CONCAT('EDB-', YEAR(`createdAt`), '-', UPPER(LEFT(SHA2(CONCAT(UUID(), ':', `requestId`), 256), 12)))
WHERE `publicReference` IS NULL;
ALTER TABLE `website_enquiries`
  MODIFY COLUMN `publicReference` VARCHAR(32) NOT NULL,
  ADD UNIQUE INDEX `website_enquiries_publicReference_key` (`publicReference`);
