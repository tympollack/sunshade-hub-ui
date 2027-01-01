import { Suspense } from 'react';
import { Skeleton } from '@digitalcanopy/ui';
import { getDashboardData } from './data';
import DashboardClient from './DashboardClient';
import { WidgetErrorBoundary } from '../../components/WidgetErrorBoundary';
import { BallKickWidget } from './widgets/BallKickWidget';
import { ChessWidget } from './widgets/ChessWidget';
import { DartUpWidget } from './widgets/DartUpWidget';
import { EcosystemLogWidget } from './widgets/EcosystemLogWidget';
import { isFeatureEnabled } from '../../lib/services/featureFlagsService';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Dashboard' };

export default async function DashboardPage() {
  const data = await getDashboardData();
  const showBallKick = isFeatureEnabled(data.featureFlags, 'widget_ballkick', true);
  const showChess = isFeatureEnabled(data.featureFlags, 'widget_chess', true);
  const showDartUp = isFeatureEnabled(data.featureFlags, 'widget_dartup', true);
  const showEcosystemLog = isFeatureEnabled(data.featureFlags, 'widget_ecosystem_log', true);
  const guestLaunchEnabled = isFeatureEnabled(data.featureFlags, 'guest_launch', true);

  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <DashboardClient
        profile={data.profile}
        edgeNodes={data.edgeNodes}
        gameLibrary={data.gameLibrary}
        ledgerHistory={data.ledgerHistory}
        gameStats={data.gameStats}
        hubAchievements={data.hubAchievements}
        chessAchievements={data.chessAchievements}
        userHubUnlocks={data.userHubUnlocks}
        userChessUnlocks={data.userChessUnlocks}
        hubEvents={data.hubEvents}
        notifications={data.notifications}
        featureFlags={data.featureFlags}
        arcadeCartridges={data.arcadeCartridges}
        arcadeUnlockedIds={data.arcadeUnlockedIds}
        castLedgerEntries={data.castLedgerEntries}
        ballKickWidget={
          showBallKick ? (
            <WidgetErrorBoundary gameName="Ball-Kick">
              <Suspense fallback={<WidgetSkeleton />}>
                <BallKickWidget userId={data.userId} />
              </Suspense>
            </WidgetErrorBoundary>
          ) : null
        }
        chessWidget={
          showChess ? (
            <WidgetErrorBoundary gameName="SunShade Chess">
              <Suspense fallback={<WidgetSkeleton />}>
                <ChessWidget userId={data.userId} />
              </Suspense>
            </WidgetErrorBoundary>
          ) : null
        }
        dartUpWidget={
          showDartUp ? (
            <WidgetErrorBoundary gameName="Dart Up!">
              <Suspense fallback={<WidgetSkeleton />}>
                <DartUpWidget userId={data.userId} guestLaunchEnabled={guestLaunchEnabled} />
              </Suspense>
            </WidgetErrorBoundary>
          ) : null
        }
        ecosystemWidget={
          showEcosystemLog ? (
            <WidgetErrorBoundary gameName="Ecosystem Log">
              <Suspense fallback={<WidgetSkeleton />}>
                <EcosystemLogWidget userId={data.userId} />
              </Suspense>
            </WidgetErrorBoundary>
          ) : null
        }
      />
    </Suspense>
  );
}

function DashboardSkeleton() {
  return (
    <div className="w-full h-screen bg-zinc-50 dark:bg-[#111111] flex items-center justify-center">
      <div className="space-y-4 w-full max-w-2xl px-8">
        <Skeleton width="33%" height={32} className="rounded bg-zinc-200 dark:bg-stone-800" />
        <div className="grid grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => <Skeleton key={i} height={96} className="rounded-xl bg-zinc-200 dark:bg-stone-800" />)}
        </div>
        <Skeleton height={256} className="rounded-xl bg-zinc-200 dark:bg-stone-800" />
      </div>
    </div>
  );
}

export function WidgetSkeleton() {
  return (
    <div className="w-full h-64 bg-zinc-100 dark:bg-[#161616] border border-zinc-200 dark:border-zinc-800/60 rounded-xl p-6">
      <Skeleton width="33%" height={24} className="rounded mb-6 bg-zinc-200 dark:bg-stone-800" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {[1, 2, 3, 4].map((i) => <Skeleton key={i} height={64} className="rounded-lg bg-zinc-200 dark:bg-stone-800" />)}
      </div>
      <div className="space-y-3">
        {[1, 2].map((i) => <Skeleton key={i} height={48} className="rounded-lg bg-zinc-200 dark:bg-stone-800" />)}
      </div>
    </div>
  );
}
