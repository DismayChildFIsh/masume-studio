import type { ArgValue, CommandNode, Project } from './domain/types.js';
import { CommandRegistry } from './master/commands/index.js';
import { decodeProjectFromHash } from './io/url-share.js';
import { SpriteRasterizer } from './renderer/sprite-rasterizer.js';
import { createEmptyProject, ProjectStore } from './state/project-store.js';
import {
  clearElement,
  el,
  installMobileTouchGuards,
} from './ui/dom-helpers.js';
import { EditorView } from './ui/editor-view.js';
import { HeaderView, type EditorTabId } from './ui/header-view.js';
import { HelpModal, type SampleProjectDef } from './ui/help-modal.js';
import { PaletteView } from './ui/palette-view.js';
import { ParamEditorModal } from './ui/param-editor-modal.js';
import { PlayView } from './ui/play-view.js';
import { SpriteEditorView } from './ui/sprite-editor-view.js';
import { SpriteManagerView } from './ui/sprite-manager-view.js';
import { VariableManagerView } from './ui/variable-manager-view.js';

/**
 * 必須DOM要素を安全に取得するヘルパー
 */
function requireElement<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`必須のDOM要素が見つかりません: #${id}`);
  }
  return found as T;
}

/**
 * ノードの引数または returnTarget を不変更新するための純粋ヘルパー
 */
function updateNodeArgument(
  project: Project,
  nodeId: string,
  argIndex: number,
  nextValue: ArgValue | null,
): Project {
  const walk = (nodes: readonly CommandNode[]): readonly CommandNode[] =>
    nodes.map((node) => {
      if (node.id === nodeId) {
        const nextArgs = [...node.arguments];
        nextArgs[argIndex] = nextValue;
        return { ...node, arguments: nextArgs };
      }
      const nextBody = node.slots.body ? walk(node.slots.body) : undefined;
      const nextElse = node.slots.elseBody
        ? walk(node.slots.elseBody)
        : undefined;
      if (nextBody !== node.slots.body || nextElse !== node.slots.elseBody) {
        return {
          ...node,
          slots: {
            ...(nextBody !== undefined ? { body: nextBody } : {}),
            ...(nextElse !== undefined ? { elseBody: nextElse } : {}),
          },
        };
      }
      return node;
    });

  return { ...project, commands: walk(project.commands) };
}

function updateNodeReturnTarget(
  project: Project,
  nodeId: string,
  targetIndex: number,
  nextTarget: readonly ['Variable', string] | null,
): Project {
  const walk = (nodes: readonly CommandNode[]): readonly CommandNode[] =>
    nodes.map((node) => {
      if (node.id === nodeId) {
        const nextTargets = [...(node.returnTargets ?? [])];
        while (nextTargets.length <= targetIndex) {
          nextTargets.push(null);
        }
        nextTargets[targetIndex] = nextTarget;
        return { ...node, returnTargets: nextTargets };
      }
      const nextBody = node.slots.body ? walk(node.slots.body) : undefined;
      const nextElse = node.slots.elseBody
        ? walk(node.slots.elseBody)
        : undefined;
      if (nextBody !== node.slots.body || nextElse !== node.slots.elseBody) {
        return {
          ...node,
          slots: {
            ...(nextBody !== undefined ? { body: nextBody } : {}),
            ...(nextElse !== undefined ? { elseBody: nextElse } : {}),
          },
        };
      }
      return node;
    });

  return { ...project, commands: walk(project.commands) };
}

/**
 * アプリケーションのエントリポイント（Composition Root / DI コンテナ）
 */
async function bootstrap(): Promise<void> {
  installMobileTouchGuards(document.body);

  const restored = await decodeProjectFromHash(window.location.hash);
  const initialProject = restored ?? createEmptyProject();

  const store = new ProjectStore(initialProject);
  const rasterizer = new SpriteRasterizer();

  const editorScreenEl = requireElement<HTMLElement>('app-editor');
  const editorHeaderEl = requireElement<HTMLElement>('editor-header');
  const editorTabsEl = requireElement<HTMLElement>('editor-tabs');
  const commandTreePanelEl = requireElement<HTMLElement>('command-tree-panel');
  const variablePanelEl = requireElement<HTMLElement>('variable-panel');
  const spritePanelEl = requireElement<HTMLElement>('sprite-panel');
  const issuePanelEl = requireElement<HTMLElement>('issue-panel');
  const fabAddEl = requireElement<HTMLButtonElement>('fab-add');
  const editorFooterEl = requireElement<HTMLElement>('editor-footer');
  const menuPopoverEl = requireElement<HTMLElement>('menu-popover');
  const paletteRootEl = requireElement<HTMLElement>('palette-root');

  const playScreenEl = requireElement<HTMLElement>('app-play');
  const playHeaderEl = requireElement<HTMLElement>('play-header');
  const gameCanvasEl = requireElement<HTMLCanvasElement>('game-canvas');
  const virtualPadEl = requireElement<HTMLElement>('virtual-pad');
  const modalRootEl = requireElement<HTMLElement>('modal-root');

  const viewportMetaEl = document.querySelector<HTMLMetaElement>(
    'meta[name="viewport"]',
  );
  const VIEWPORT_EDITOR = 'width=device-width, initial-scale=1.0, viewport-fit=cover';
  const VIEWPORT_PLAY =
    'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';
  const setPlayPinchLocked = (locked: boolean): void => {
    viewportMetaEl?.setAttribute('content', locked ? VIEWPORT_PLAY : VIEWPORT_EDITOR);
  };

  playScreenEl.addEventListener(
    'touchstart',
    (ev) => {
      if (ev.touches.length > 1) ev.preventDefault();
    },
    { passive: false },
  );
  playScreenEl.addEventListener(
    'touchmove',
    (ev) => {
      if (ev.touches.length > 1) ev.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener(
    'gesturestart',
    (ev) => {
      if (!playScreenEl.hidden) ev.preventDefault();
    },
    { passive: false },
  );

  const helpModal = new HelpModal(modalRootEl);
  let spriteManagerView: SpriteManagerView;
  const spriteEditorView = new SpriteEditorView({
    modalRootEl,
    onSave: (sprite, isEdit) => {
      store.dispatch((prev) => {
        const list = prev.sprites ?? [];
        const nextSprites = isEdit
          ? list.map((s) => (s.id === sprite.id ? sprite : s))
          : [...list, sprite];
        return { ...prev, sprites: nextSprites };
      });
      spriteManagerView.scrollToAndSelectSprite(sprite.id);
    },
  });
  let showVarTypeNames = true;
  const paramModal = new ParamEditorModal({
    modalRootEl,
    rasterizer,
    getCustomSprites: () => store.getSnapshot().project.sprites ?? [],
    getShowVarTypeNames: () => showVarTypeNames,
  });

  const tabPanels: Record<EditorTabId, HTMLElement> = {
    commands: commandTreePanelEl,
    variables: variablePanelEl,
    sprites: spritePanelEl,
    issues: issuePanelEl,
  };
  const tabScrollTops = new Map<EditorTabId, number>();
  let currentTab: EditorTabId = 'commands';

  const syncTabPanels = (tab: EditorTabId): void => {
    const prevPanel = tabPanels[currentTab];
    if (!prevPanel.hidden) {
      tabScrollTops.set(currentTab, prevPanel.scrollTop);
    }
    currentTab = tab;
    commandTreePanelEl.hidden = tab !== 'commands';
    variablePanelEl.hidden = tab !== 'variables';
    spritePanelEl.hidden = tab !== 'sprites';
    issuePanelEl.hidden = tab !== 'issues';
    const nextPanel = tabPanels[tab];
    nextPanel.scrollTop = tabScrollTops.get(tab) ?? 0;
  };

  let headerView: HeaderView;
  let paletteView: PaletteView;
  let editorView: EditorView;
  let playView: PlayView;

  const variableView = new VariableManagerView({
    store,
    containerEl: variablePanelEl,
    onJumpToNode: (nodeId) => {
      headerView.setActiveTab('commands');
      editorView.scrollToAndHighlightNode(nodeId);
    },
  });

  spriteManagerView = new SpriteManagerView({
    store,
    containerEl: spritePanelEl,
    callbacks: {
      onAddSprite: () => {
        spriteEditorView.open(store.getSnapshot().project.sprites ?? []);
      },
      onEditSprite: (spriteId) => {
        spriteEditorView.open(store.getSnapshot().project.sprites ?? [], spriteId);
      },
    },
  });

  const openHelpWithSampleLoader = (): void => {
    helpModal.openReference((sample: SampleProjectDef) => {
      helpModal.openConfirm(
        'サンプルを読み込む',
        `「${sample.title}」を読み込みますか？現在の編集内容は破棄されます。`,
        () => {
          void (async () => {
            const loaded = sample.hash
              ? ((await decodeProjectFromHash(sample.hash)) ?? sample.project)
              : sample.project;
            // プレイ画面から開いた場合も安全にエディタへ戻して読み込む
            playView.close();
            setPlayPinchLocked(false);
            editorScreenEl.hidden = false;
            store.loadProject(loaded);
            headerView.setActiveTab('commands');
          })();
        },
      );
    });
  };

  editorView = new EditorView({
    store,
    containerEl: commandTreePanelEl,
    showArgumentNames: true,
    rasterizer,
    callbacks: {
      onOpenAddModal: (parentId, slotKey, insertIndex) => {
        paletteView.openPicker(parentId, slotKey, insertIndex);
      },
      onOpenArgModal: (node, argIndex, paramSpec, ancestors) => {
        paramModal.openArgEditor({
          project: store.getSnapshot().project,
          ancestors,
          paramSpec,
          currentValue: node.arguments[argIndex] ?? null,
          onApply: (nextVal) => {
            store.dispatch((prev) =>
              updateNodeArgument(prev, node.id, argIndex, nextVal),
            );
          },
        });
      },
      onOpenReturnTargetModal: (node, targetIndex, ancestors) => {
        const currentProject = store.getSnapshot().project;
        const defId = CommandRegistry.extractDefineId(node.commandId);
        const defNode = currentProject.commands.find(
          (c) => c.commandId === 'define' && c.id === defId,
        );
        const retDef = defNode?.returns?.[targetIndex];
        const retName = retDef?.name.trim() || `戻り値${targetIndex + 1}`;
        const retVarType = retDef?.varType ?? 'scalar';
        paramModal.openArgEditor({
          project: currentProject,
          ancestors,
          paramSpec: {
            name: `${retName}格納先`,
            allowedTypes: ['Variable'],
            allowedVarTypes: [retVarType],
            ...(retDef?.structId ? { requiredStructId: retDef.structId } : {}),
            ...(retDef?.enumId ? { requiredEnumId: retDef.enumId } : {}),
            rejectReadOnly: true,
          },
          currentValue: node.returnTargets?.[targetIndex] ?? null,
          onApply: (nextVal) => {
            const safeTarget =
              nextVal && nextVal[0] === 'Variable' ? nextVal : null;
            store.dispatch((prev) =>
              updateNodeReturnTarget(prev, node.id, targetIndex, safeTarget),
            );
          },
        });
      },
      onOpenDefineModal: (defineNode) => {
        paramModal.openDefineSettings({
          defineNode,
          structs: store.getSnapshot().project.structs ?? [],
          enums: store.getSnapshot().project.enums ?? [],
          onSave: (nextParams, nextLocalVars, nextReturns) => {
            store.updateDefine(
              defineNode.id,
              nextParams,
              nextLocalVars,
              nextReturns,
            );
          },
        });
      },
      onOpenLocalVarsModal: (containerNode) => {
        const title = CommandRegistry.isBuiltinId(containerNode.commandId)
          ? (CommandRegistry.getSpec(containerNode.commandId)?.name ?? containerNode.commandId)
          : containerNode.commandId;
        paramModal.openLocalVarsSettings({
          title,
          node: containerNode,
          structs: store.getSnapshot().project.structs ?? [],
          enums: store.getSnapshot().project.enums ?? [],
          onSave: (nextLocalVars, nextBuiltinLocalNames) => {
            store.updateContainerLocalVars(
              containerNode.id,
              nextLocalVars,
              nextBuiltinLocalNames,
            );
          },
        });
      },
    },
  });

  headerView = new HeaderView({
    store,
    headerEl: editorHeaderEl,
    tabsEl: editorTabsEl,
    menuEl: menuPopoverEl,
    callbacks: {
      onTabChange: (tab) => {
        syncTabPanels(tab);
        paletteView.setActiveTab(tab);
      },
      onToggleArgumentNames: (show) => {
        editorView.setShowArgumentNames(show);
      },
      onToggleButtonNames: (show) => {
        editorView.setShowButtonNames(show);
      },
      onToggleVarTypeNames: (show) => {
        showVarTypeNames = show;
      },
      onConfirmNewProject: (proceed) => {
        helpModal.openConfirm(
          '新規プロジェクト作成',
          '現在の編集内容は破棄されます。新しいプロジェクトを作成しますか？',
          proceed,
        );
      },
      onConfirmReturnHome: (proceed) => {
        helpModal.openConfirm(
          'ホームへ戻る',
          '現在の編集内容は破棄されます。ホームへ戻りますか？',
          proceed,
        );
      },
      onNotifyMessage: (title, message) => {
        helpModal.openMessage(title, message);
      },
      onOpenHelp: openHelpWithSampleLoader,
    },
  });

  editorView.setShowArgumentNames(headerView.getShowArgumentNames());
  editorView.setShowButtonNames(headerView.getShowButtonNames());
  showVarTypeNames = headerView.getShowVarTypeNames();

  playView = new PlayView({
    screenEl: playScreenEl,
    headerEl: playHeaderEl,
    canvasEl: gameCanvasEl,
    padEl: virtualPadEl,
    modalRootEl,
    callbacks: {
      onExitPlay: () => {
        setPlayPinchLocked(false);
        editorScreenEl.hidden = false;
      },
      onShowRuntimeError: (error) => {
        helpModal.openRuntimeError(error, (nodeId) => {
          playView.close();
          setPlayPinchLocked(false);
          editorScreenEl.hidden = false;
          headerView.setActiveTab('commands');
          editorView.scrollToAndHighlightNode(nodeId);
        });
      },
      onNotifyMessage: (title, message) => {
        helpModal.openMessage(title, message);
      },
      onOpenHelp: openHelpWithSampleLoader,
    },
  });

  paletteView = new PaletteView({
    store,
    footerEl: editorFooterEl,
    fabEl: fabAddEl,
    paletteRootEl,
    callbacks: {
      getPlacementContext: (parentId) =>
        editorView.getPlacementContextForParent(parentId),
      onPlayRequested: () => {
        setPlayPinchLocked(true);
        editorScreenEl.hidden = true;
        playView.openAndStart(store.getSnapshot().project);
      },
      onPlayBlockedByErrors: () => {
        headerView.setActiveTab('issues');
      },
      onAddVariableRequested: () => {
        variableView.addNewVariable();
      },
      onAddSpriteRequested: () => {
        spriteEditorView.open(store.getSnapshot().project.sprites ?? []);
      },
    },
  });

  const renderIssues = (): void => {
    const diagnostics = store.getSnapshot().diagnostics;
    clearElement(issuePanelEl);

    if (diagnostics.length === 0) {
      issuePanelEl.appendChild(
        el(
          'div',
          { className: 'empty-hint' },
          '問題は見つかりませんでした。ゲームを再生できます。',
        ),
      );
      return;
    }

    for (const d of diagnostics) {
      const isErr = d.severity === 'error';
      issuePanelEl.appendChild(
        el(
          'div',
          { className: 'cmd-node-wrap' },
          el(
            'div',
            {
              className: `cmd-row ${isErr ? 'is-has-error' : 'is-has-warning'}`,
              onClick: () => {
                if (d.target === 'variable' && d.variableId) {
                  headerView.setActiveTab('variables');
                  variableView.scrollToAndSelectVariable(d.variableId);
                } else if (d.target === 'sprite' && d.spriteId) {
                  headerView.setActiveTab('sprites');
                  spriteManagerView.scrollToAndSelectSprite(d.spriteId);
                } else {
                  headerView.setActiveTab('commands');
                  editorView.scrollToAndHighlightNode(d.nodeId);
                }
              },
            },
            el(
              'span',
              { className: `badge ${isErr ? 'badge-error' : 'badge-warn'}` },
              isErr ? 'エラー' : '警告',
            ),
            el('span', { className: 'cmd-title' }, d.message),
          ),
        ),
      );
    }
  };

  store.subscribe((_, reason) => {
    if (reason === 'reset') {
      tabScrollTops.clear();
      tabPanels[currentTab].scrollTop = 0;
    }
    renderIssues();
  });
  renderIssues();

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'F1') {
      ev.preventDefault();
      openHelpWithSampleLoader();
    }
  });

  syncTabPanels(headerView.getActiveTab());

  // 起動時にURLハッシュから有効なプロジェクトが復元され、かつエラーが無い場合は即座にプレイ画面を表示
  if (restored !== null && store.getSnapshot().canPlay) {
    setPlayPinchLocked(true);
    editorScreenEl.hidden = true;
    playView.openAndStart(store.getSnapshot().project);
  }
}

void bootstrap();