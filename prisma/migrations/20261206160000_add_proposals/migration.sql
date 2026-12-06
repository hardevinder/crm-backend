CREATE TABLE `proposals` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `reference` VARCHAR(40) NOT NULL,
  `clientId` INTEGER NULL,
  `recipientName` VARCHAR(200) NOT NULL,
  `recipientEmail` VARCHAR(254) NOT NULL,
  `organization` VARCHAR(200) NOT NULL,
  `title` VARCHAR(200) NOT NULL,
  `scope` TEXT NOT NULL,
  `deliverables` TEXT NOT NULL,
  `timeline` TEXT NOT NULL,
  `paymentTerms` TEXT NOT NULL,
  `currency` CHAR(3) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `validUntil` DATETIME(3) NULL,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `proposals_reference_key` (`reference`),
  INDEX `proposals_clientId_idx` (`clientId`),
  INDEX `proposals_archived_createdAt_idx` (`archived`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `proposals` ADD CONSTRAINT `proposals_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `Client`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
