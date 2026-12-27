// The drawings beside a post, in X's manner.

import type { ReactNode } from "react";

function Drawing({ children }: { readonly children: ReactNode }) {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			height="18"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.8"
			viewBox="0 0 24 24"
			width="18"
		>
			{children}
		</svg>
	);
}

export const RepliesIcon = () => (
	<Drawing>
		<path d="M10 4h4a7.2 7.2 0 0 1 2.6 13.9L10 21.3v-3.2a7.05 7.05 0 0 1 0-14.1Z" />
	</Drawing>
);

export const RepostsIcon = () => (
	<Drawing>
		<path d="m3 8.6 3.8-3.6 3.8 3.6M6.8 5.4v10.2a2.6 2.6 0 0 0 2.6 2.6H13M21 15.4 17.200 19l-3.8-3.600M17.200 18.600V8.400a2.6 2.600 0 0 0-2.600-2.600H11" />
	</Drawing>
);

export const LikesIcon = () => (
	<Drawing>
		<path d="M12 20.300C6.600 16.700 3.300 13.200 3.300 9.300A4.900 4.900 0 0 1 8.200 4.300c1.600 0 3 .8 3.800 2.100a4.500 4.500 0 0 1 3.800-2.100 4.900 4.900 0 0 1 4.900 5c0 3.900-3.300 7.400-8.700 11Z" />
	</Drawing>
);

export const ViewsIcon = () => (
	<Drawing>
		<path d="M5 20.500V11M10 20.500V3.500M14.500 20.500V13.500M19.500 20.500V7.500" />
	</Drawing>
);

export const BookmarkedIcon = () => (
	<svg aria-hidden="true" fill="currentColor" height="18" viewBox="0 0 24 24" width="18">
		<path d="M6.500 3h11A1.500 1.500 0 0 1 19 4.500v17.100l-7-4.900-7 4.900V4.500A1.500 1.500 0 0 1 6.500 3Z" />
	</svg>
);

export const ChatsIcon = () => (
	<Drawing>
		<path d="M4 5.500h16v11H10.500L6 20.500v-4H4Z" />
	</Drawing>
);

/** The badge after a name; its colour says whose. */
export const BadgeIcon = ({ label }: { readonly label: string }) => (
	<svg aria-label={label} fill="currentColor" height="18" role="img" viewBox="0 0 24 24" width="18">
		<path
			d="M12 1.800 14.700 3.900 18.100 3.700 19.200 6.900 22 8.900 21 12.100 22 15.200 19.200 17.200 18.100 20.400 14.700 20.200 12 22.300 9.300 20.200 5.900 20.400 4.800 17.200 2 15.200 3 12.100 2 8.900 4.800 6.900 5.900 3.700 9.300 3.900ZM10.600 16.400 17 9.900 15.500 8.500 10.600 13.500 8.400 11.300 7 12.800Z"
			fillRule="evenodd"
		/>
	</svg>
);

export const XLogo = () => (
	<svg aria-hidden="true" fill="currentColor" height="28" viewBox="0 0 24 24" width="28">
		<path d="M18.244 2.250h3.308l-7.227 8.260 8.502 11.240H16.170l-5.214-6.817L4.990 21.750H1.680l7.730-8.835L1.254 2.250H8.080l4.713 6.231Zm-1.161 17.520h1.833L7.084 4.126H5.117Z" />
	</svg>
);
