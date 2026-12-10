import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

/** Query string every list endpoint accepts. */
export class ListQueryDto {
  /** Page number, starting at 1. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  /** Items per page (1 to 100, default 25). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize?: number;

  /** Free-text search. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function paging(query: ListQueryDto): { page: number; pageSize: number; skip: number; take: number; q: string } {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize, q: (query.q ?? '').trim() };
}

export function pageOf<T>(items: T[], total: number, p: { page: number; pageSize: number }): Page<T> {
  return { items, total, page: p.page, pageSize: p.pageSize };
}

export class OkDto {
  ok!: boolean;
}

export const OK: OkDto = { ok: true };
