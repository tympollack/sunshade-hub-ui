'use client';

import React, { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { AnalyticsProvider, useAnalytics } from '@digitalcanopy/analytics/react';

function HubRoutePageviewTracker() {
  const pathname = usePathname() || '/';
  const analytics = useAnalytics();

  useEffect(() => {
    analytics.pageview(pathname);
  }, [analytics, pathname]);

  return null;
}

export function HubTelemetryProvider({ children }: { children: React.ReactNode }) {
  return (
    <AnalyticsProvider
      appId="sunshade-hub"
      endpoint="/api/telemetry"
      batchSize={5}
      flushIntervalMs={2500}
    >
      <HubRoutePageviewTracker />
      {children}
    </AnalyticsProvider>
  );
}
