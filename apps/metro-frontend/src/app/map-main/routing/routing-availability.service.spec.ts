import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { API_BASE_URL } from '@metro/shared/api';
import { RoutingAvailabilityService } from './routing-availability.service';

describe('RoutingAvailabilityService', () => {
  let service: RoutingAvailabilityService;
  let http: HttpTestingController;

  beforeEach(() => {
    jest.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: '/api' },
      ],
    });
    service = TestBed.inject(RoutingAvailabilityService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    jest.useRealTimers();
  });

  it('recovers after a gateway error and a network failure', () => {
    const enabled = jest.fn();
    service.fetchEnabled().subscribe(enabled);

    http.expectOne('/api/graphql').flush(null, { status: 503, statusText: 'Unavailable' });
    expect(enabled).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1_000);
    http.expectOne('/api/graphql').error(new ProgressEvent('error'));
    jest.advanceTimersByTime(2_000);
    http.expectOne('/api/graphql').flush({ data: { routingEnabled: true } });

    expect(enabled).toHaveBeenCalledTimes(1);
    expect(enabled).toHaveBeenCalledWith(true);
  });

  it('honors an explicitly disabled response without retrying', () => {
    const enabled = jest.fn();
    service.fetchEnabled().subscribe(enabled);
    http.expectOne('/api/graphql').flush({ data: { routingEnabled: false } });

    expect(enabled).toHaveBeenCalledWith(false);
    jest.advanceTimersByTime(60_000);
    http.expectNone('/api/graphql');
  });

  it('cancels a pending retry when the subscriber leaves', () => {
    const subscription = service.fetchEnabled().subscribe();
    http.expectOne('/api/graphql').flush(null, { status: 502, statusText: 'Bad Gateway' });
    subscription.unsubscribe();

    jest.advanceTimersByTime(60_000);
    http.expectNone('/api/graphql');
  });
});
