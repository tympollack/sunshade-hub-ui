'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Bell,
  X,
  CheckCheck,
  Megaphone,
  Hexagon,
  Server,
  ShieldCheck,
  Trash2,
  ChevronRight,
} from 'lucide-react';
import { AtmosphericBadge, Modal } from '@digitalcanopy/ui';
import {
  resolveNotificationAction,
  type DashboardDestination,
} from '../broadcastRouting';
import type { HubNotification } from '../types';

interface NotificationsModalProps {
  isOpen: boolean;
  onClose: () => void;
  notifications: HubNotification[];
  readIds: Set<string>;
  onMarkAllAsRead: () => void;
  onDismissNotification: (id: string) => void;
  onNavigateView?: (view: string) => void;
  onNavigateDestination?: (destination: DashboardDestination) => void;
}

export function NotificationsModal({
  isOpen,
  onClose,
  notifications,
  readIds,
  onMarkAllAsRead,
  onDismissNotification,
  onNavigateView,
  onNavigateDestination,
}: NotificationsModalProps) {
  const [activeFilter, setActiveFilter] = useState<'all' | 'announcement' | 'reward' | 'node' | 'security'>('all');

  const filteredNotifications = notifications.filter((notif) => {
    if (activeFilter === 'all') return true;
    return notif.category === activeFilter;
  });

  const countAnnouncements = notifications.filter((n) => n.category === 'announcement').length;
  const countRewards = notifications.filter((n) => n.category === 'reward').length;
  const countNodes = notifications.filter((n) => n.category === 'node').length;

  const unreadCount = notifications.filter((n) => !readIds.has(n.id)).length;

  const getCategoryIcon = (category: string) => {
    switch (category) {
      case 'announcement':
        return <Megaphone size={16} className="text-orange-500" />;
      case 'reward':
        return <Hexagon size={16} className="text-amber-500" />;
      case 'node':
        return <Server size={16} className="text-emerald-500" />;
      case 'security':
        return <ShieldCheck size={16} className="text-blue-500" />;
      default:
        return <Bell size={16} className="text-zinc-400" />;
    }
  };

  const getCategoryVariant = (category: string) => {
    switch (category) {
      case 'announcement':
        return 'core' as const;
      case 'reward':
        return 'cozy' as const;
      case 'node':
        return 'success' as const;
      case 'security':
        return 'telemetry' as const;
      default:
        return 'neutral' as const;
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      hideCloseButton
      size="md"
      className="bg-[#161616] border border-zinc-800 rounded-2xl w-full max-w-xl h-[560px] p-0 overflow-hidden shadow-2xl text-zinc-100"
      bodyClassName="p-0 flex flex-col flex-1 min-h-0 overflow-hidden"
      headerClassName="p-5 border-b border-zinc-800/80 bg-[#161616]"
      icon={
        <div className="p-2.5 rounded-xl bg-orange-500/10 border border-orange-500/20 text-orange-500">
          <Bell size={18} />
        </div>
      }
      title={
        <div className="flex items-center gap-2">
          <span id="notifications-title" className="font-bold text-white text-lg">
            System Notifications
          </span>
          {unreadCount > 0 && (
            <AtmosphericBadge label={`${unreadCount} New`} variant="core" size="sm" />
          )}
        </div>
      }
      subtitle={
        <span className="text-xs text-zinc-400">
          Ecosystem broadcasts, reward distributions &amp; node health
        </span>
      }
      headerExtra={
        <div className="flex items-center gap-2">
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={onMarkAllAsRead}
              className="text-xs font-semibold text-orange-400 hover:text-orange-300 flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-orange-500/10 hover:bg-orange-500/20 border border-orange-500/20 transition-colors"
              title="Mark all as read"
            >
              <CheckCheck size={14} />
              <span className="hidden sm:inline">Mark read</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors"
            title="Close notifications"
            aria-label="Close notifications"
          >
            <X size={18} />
          </button>
        </div>
      }
      footer={
        <div className="w-full text-center text-[11px] text-zinc-400">
          SunShade Ecosystem Sentinel • Real-Time Alert Mesh
        </div>
      }
      footerClassName="p-3 bg-zinc-900/60 border-t border-zinc-800 justify-center"
    >

        {/* Filter Category Tabs with Dynamic Counts */}
        <div className="flex items-center gap-1 px-4 py-2 border-b border-zinc-800/60 bg-zinc-900/40 overflow-x-auto text-xs font-semibold shrink-0">
          <button
            onClick={() => setActiveFilter('all')}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
              activeFilter === 'all'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            All ({notifications.length})
          </button>
          <button
            onClick={() => setActiveFilter('announcement')}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
              activeFilter === 'announcement'
                ? 'bg-zinc-800 text-orange-400 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Announcements ({countAnnouncements})
          </button>
          <button
            onClick={() => setActiveFilter('reward')}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
              activeFilter === 'reward'
                ? 'bg-zinc-800 text-amber-400 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Rewards & HT ({countRewards})
          </button>
          <button
            onClick={() => setActiveFilter('node')}
            className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
              activeFilter === 'node'
                ? 'bg-zinc-800 text-emerald-400 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Nodes & Cluster ({countNodes})
          </button>
        </div>

        {/* Notifications List Container with Custom Themed Scrollbar */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar min-h-0">
          {filteredNotifications.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center py-12 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-zinc-800/60 flex items-center justify-center mx-auto text-zinc-400">
                <Bell size={20} />
              </div>
              <p className="text-sm font-semibold text-zinc-300">No notifications here</p>
              <p className="text-xs text-zinc-400 max-w-xs mx-auto">
                You are all caught up on system updates, token distributions, and edge node events.
              </p>
            </div>
          ) : (
            filteredNotifications.map((notif) => {
              const isRead = readIds.has(notif.id);
              return (
                <div
                  key={notif.id}
                  className={`p-3.5 rounded-xl transition-colors relative group ${
                    isRead
                      ? 'bg-zinc-900/30 hover:bg-zinc-900/60 border border-zinc-800/40'
                      : 'bg-orange-500/[0.07] border border-orange-500/20 hover:bg-orange-500/[0.09]'
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <div className="p-2 rounded-lg bg-zinc-800/70 shrink-0 mt-0.5">
                      {getCategoryIcon(notif.category)}
                    </div>

                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-white">
                            {notif.title}
                          </span>
                          <AtmosphericBadge
                            label={notif.category}
                            variant={getCategoryVariant(notif.category)}
                            size="sm"
                          />
                          {!isRead && (
                            <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" title="Unread" />
                          )}
                        </div>

                        <span className="text-[10px] text-zinc-400 whitespace-nowrap">
                          {new Date(notif.created_at).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </span>
                      </div>

                      <p className="text-xs text-zinc-400 leading-relaxed">
                        {notif.message}
                      </p>

                      <div className="flex items-center justify-between pt-1">
                        {notif.action_label && (() => {
                          const action = resolveNotificationAction(notif);
                          const actionClassName =
                            'text-[11px] font-semibold text-orange-400 hover:text-orange-300 flex items-center gap-1';

                          if (action.kind === 'relative') {
                            return (
                              <Link
                                href={action.link}
                                onClick={onClose}
                                className={actionClassName}
                              >
                                {action.label} <ChevronRight size={12} />
                              </Link>
                            );
                          }

                          if (action.kind === 'external') {
                            return (
                              <a
                                href={action.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={onClose}
                                className={actionClassName}
                              >
                                {action.label} <ChevronRight size={12} />
                              </a>
                            );
                          }

                          if (action.kind === 'deep_link') {
                            return (
                              <a
                                href={action.link}
                                onClick={onClose}
                                className={actionClassName}
                              >
                                {action.label} <ChevronRight size={12} />
                              </a>
                            );
                          }

                          return (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                if (onNavigateDestination) {
                                  onNavigateDestination({
                                    view: action.view,
                                    drawer: action.drawer,
                                  });
                                } else if (action.view) {
                                  onNavigateView?.(action.view);
                                }
                              }}
                              className={actionClassName}
                            >
                              {action.label} <ChevronRight size={12} />
                            </button>
                          );
                        })()}

                        <button
                          onClick={() => onDismissNotification(notif.id)}
                          className="text-zinc-400 hover:text-rose-500 text-[11px] ml-auto opacity-0 group-hover:opacity-100 transition-opacity p-1"
                          title="Dismiss notification"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

    </Modal>
  );
}
