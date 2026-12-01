CREATE TABLE `PaymentRefund` (
 `id` INTEGER NOT NULL AUTO_INCREMENT, `paymentId` INTEGER NOT NULL, `invoiceId` INTEGER NOT NULL,
 `amount` DECIMAL(12,2) NOT NULL, `refundDate` DATETIME(3) NOT NULL, `mode` VARCHAR(191) NOT NULL,
 `reference` VARCHAR(191) NOT NULL, `reason` TEXT NOT NULL, `recordedBy` INTEGER NOT NULL,
 `requestKey` VARCHAR(191) NOT NULL, `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE INDEX `PaymentRefund_requestKey_key` (`requestKey`), UNIQUE INDEX `PaymentRefund_paymentId_reference_key` (`paymentId`,`reference`),
 INDEX `PaymentRefund_invoiceId_idx` (`invoiceId`), PRIMARY KEY (`id`),
 CONSTRAINT `PaymentRefund_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `ClientPayment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT `PaymentRefund_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `ClientInvoice` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `RefundEmailHistory` (
 `id` INTEGER NOT NULL AUTO_INCREMENT, `refundId` INTEGER NOT NULL, `recipient` VARCHAR(191) NOT NULL,
 `subject` VARCHAR(191) NOT NULL, `templateName` VARCHAR(191) NOT NULL, `sentBy` INTEGER NOT NULL,
 `status` VARCHAR(191) NOT NULL, `error` VARCHAR(191) NULL, `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 INDEX `RefundEmailHistory_refundId_idx` (`refundId`), PRIMARY KEY (`id`),
 CONSTRAINT `RefundEmailHistory_refundId_fkey` FOREIGN KEY (`refundId`) REFERENCES `PaymentRefund` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
