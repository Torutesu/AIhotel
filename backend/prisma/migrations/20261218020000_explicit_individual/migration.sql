-- Legacy INDIVIDUAL includes unclassified rows. Only a fresh PMS import can confirm them.
ALTER TABLE "Reservation" ADD COLUMN "individualConfirmed" BOOLEAN NOT NULL DEFAULT false;
