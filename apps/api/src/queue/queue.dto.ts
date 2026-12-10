export class QueueRecipientDto {
  address!: string;
  /** Why delivery to this recipient is waiting, when Postfix gave a reason. */
  delayReason!: string | null;
}

export class QueueItemDto {
  /** Postfix queue id. */
  id!: string;
  /** Postfix queue name: active, deferred, hold or incoming. */
  queueName!: string;
  sender!: string;
  recipients!: QueueRecipientDto[];
  /** Message size in bytes. */
  size!: number;
  arrivedAt!: Date | null;
  /** The first delay reason among the recipients, for a one-line summary. */
  reason!: string | null;
}

export class QueueListDto {
  items!: QueueItemDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
