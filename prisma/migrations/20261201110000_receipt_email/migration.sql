CREATE TABLE `ReceiptEmailHistory` (
 `id` INTEGER NOT NULL AUTO_INCREMENT,
 `paymentId` INTEGER NOT NULL,
 `recipient` VARCHAR(191) NOT NULL,
 `subject` VARCHAR(191) NOT NULL,
 `templateName` VARCHAR(191) NOT NULL,
 `sentBy` INTEGER NOT NULL,
 `status` VARCHAR(191) NOT NULL,
 `error` VARCHAR(191) NULL,
 `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 INDEX `ReceiptEmailHistory_paymentId_idx`(`paymentId`),
 PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
