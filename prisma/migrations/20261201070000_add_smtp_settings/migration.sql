CREATE TABLE `SmtpSettings` (
  `id` INTEGER NOT NULL,
  `host` VARCHAR(191) NOT NULL,
  `port` INTEGER NOT NULL,
  `encryption` VARCHAR(191) NOT NULL,
  `username` VARCHAR(191) NOT NULL,
  `encryptedPassword` TEXT NOT NULL,
  `senderName` VARCHAR(191) NOT NULL,
  `senderEmail` VARCHAR(191) NOT NULL,
  `replyTo` VARCHAR(191) NOT NULL DEFAULT '',
  `enabled` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
