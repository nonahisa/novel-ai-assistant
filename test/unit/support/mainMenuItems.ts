import {
  buildMenuCategories,
  type MainMenuInput,
  type MainMenuItem,
} from "../../../src/core/mainMenuModel";

/** メニューの並びを決める物の、ふつうの形（手元の作者モードで、作品を1つ選んでいる） */
export function menuInput(over: Partial<MainMenuInput> = {}): MainMenuInput {
  return {
    hasSelectedWork: true,
    hasAnyWork: true,
    mode: "author",
    runtimeAllowsProcesses: true,
    aiGray: () => undefined,
    ...over,
  };
}

/** いまの並びに出ている操作の全部（選んだ作品に合わない灰色の物も含む。探す欄の答えは含まない） */
export function shownItems(over: Partial<MainMenuInput> = {}): MainMenuItem[] {
  return buildMenuCategories(menuInput(over)).flatMap((category) =>
    category.sections.flatMap((section) => section.items)
  );
}

/** いまの並びのうち、選んだ作品に使う操作（合わなくて灰色の物は除く） */
export function listedItems(over: Partial<MainMenuInput> = {}): MainMenuItem[] {
  return shownItems(over).filter((item) => !item.unfit);
}

export function listedCommands(over: Partial<MainMenuInput> = {}): string[] {
  return listedItems(over).map((item) => item.command);
}

/** 作品を選んでいるときか、いないときの、どちらかで並ぶ操作 */
export function everListed(over: Partial<MainMenuInput> = {}): Set<string> {
  return new Set([
    ...listedCommands(over),
    ...listedCommands({ ...over, hasSelectedWork: false }),
  ]);
}

/** 分類・小分類・操作の名前を、字下げで並べた形（画面の並びの写し） */
export function menuOutline(over: Partial<MainMenuInput> = {}): string[] {
  return buildMenuCategories(menuInput(over)).flatMap((category) => [
    category.label,
    ...category.sections.flatMap((section) => [
      ...(section.label ? ["  " + section.label] : []),
      ...section.items.map((item) => (section.label ? "    " : "  ") + item.label),
    ]),
  ]);
}
