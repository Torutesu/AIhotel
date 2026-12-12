/*
  Warnings:

  - Added the required column `rowCount` to the `IntegrationImportChunk` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "IntegrationImportChunk" ADD COLUMN     "rowCount" INTEGER NOT NULL;
