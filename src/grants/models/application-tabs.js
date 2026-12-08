const APPLICATION_TABS = ["claims", "requirements"];

// An application page is offered only for a grant that configures its banner.
export const offersApplicationPage = (grant, name) =>
  Boolean(grant.pages?.[name]?.details?.banner);

export const availableTabsFor = (grant) =>
  APPLICATION_TABS.filter((name) => offersApplicationPage(grant, name));
