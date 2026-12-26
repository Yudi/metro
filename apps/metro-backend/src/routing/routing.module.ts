import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { MotisRoutingClient } from './motis-routing.client';
import { MotisTransferRulesLoader } from './motis-transfer-rules.loader';
import { RoutingResolver } from './routing.resolver';
import { RoutingService } from './routing.service';
import { RoutingLiveService } from './routing-live.service';
import { ROUTING_LIVE_ENRICHER } from './routing-live.port';
import { RoutingRefreshService } from './routing-refresh.service';
import { RealtimeModule } from '../realtime/realtime.module';
import { RailIntegrationClientModule } from '../rail-integration/rail-integration-client.module';

@Module({
  imports: [HttpModule, RealtimeModule, RailIntegrationClientModule],
  providers: [
    MotisRoutingClient,
    MotisTransferRulesLoader,
    RoutingResolver,
    RoutingService,
    RoutingLiveService,
    RoutingRefreshService,
    { provide: ROUTING_LIVE_ENRICHER, useExisting: RoutingLiveService },
  ],
  exports: [RoutingService],
})
export class RoutingModule {}
