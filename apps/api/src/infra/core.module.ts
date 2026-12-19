import { type DynamicModule, Global, Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from './prisma.service';
import { RedisService } from './redis.service';

/**
 * The configuration, database, Redis and audit log, available to every
 * module without importing anything. Feature modules (and the global jobs,
 * events and internal-API modules) rely on these being global.
 */
@Global()
@Module({})
export class CoreModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: CoreModule,
      providers: [{ provide: CONFIG, useValue: config }, PrismaService, RedisService, AuditService],
      exports: [CONFIG, PrismaService, RedisService, AuditService],
    };
  }
}
