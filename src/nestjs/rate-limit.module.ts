import { DynamicModule, Module, Provider } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { RateLimitGuard } from './rate-limit.guard';
import { RATE_LIMIT_OPTIONS, RateLimitModuleOptions } from './rate-limit.options';

export interface RateLimitModuleAsyncOptions {
  imports?: any[];
  inject?: any[];
  useFactory: (...args: any[]) => RateLimitModuleOptions | Promise<RateLimitModuleOptions>;
  /** Register the guard globally. Decided here, not in the factory, because providers are fixed before it runs. */
  global?: boolean;
}

@Module({})
export class RateLimitModule {
  static forRoot(options: RateLimitModuleOptions): DynamicModule {
    return RateLimitModule.build([{ provide: RATE_LIMIT_OPTIONS, useValue: options }], [], options.global);
  }

  static forRootAsync(options: RateLimitModuleAsyncOptions): DynamicModule {
    return RateLimitModule.build(
      [{ provide: RATE_LIMIT_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] }],
      options.imports ?? [],
      options.global,
    );
  }

  private static build(providers: Provider[], imports: any[], global?: boolean): DynamicModule {
    return {
      module: RateLimitModule,
      global: true,
      imports,
      providers: [...providers, RateLimitGuard, ...(global ? [{ provide: APP_GUARD, useExisting: RateLimitGuard }] : [])],
      exports: [RATE_LIMIT_OPTIONS, RateLimitGuard],
    };
  }
}
