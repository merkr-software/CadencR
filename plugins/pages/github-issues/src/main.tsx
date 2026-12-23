import { mount } from "@shared/mount";
import { TicketsPage } from "@shared/TicketsPage";

import { GitHubSource } from "./source";

// Cadencr holds the GitHub account and makes the requests: nothing to set up here.
mount(<TicketsPage source={new GitHubSource()} />);
