import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { API_BASE_URL } from '@metro/shared/api';
import { catchError, map, of, retry, throwError, timer } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class RoutingAvailabilityService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = `${inject(API_BASE_URL)}/graphql`;

  fetchEnabled() {
    return this.http
      .post<{ data?: { routingEnabled?: boolean } }>(this.apiUrl, {
        query: 'query RoutingAvailability { routingEnabled }',
      })
      .pipe(
        retry({
          delay: (error: unknown, attempt) => {
            if (
              error instanceof HttpErrorResponse &&
              (error.status === 0 || error.status >= 500)
            ) {
              return timer(Math.min(1_000 * 2 ** (attempt - 1), 30_000));
            }
            return throwError(() => error);
          },
        }),
        map((response) => response?.data?.routingEnabled === true),
        catchError(() => of(false)),
      );
  }
}
